import { and, eq, inArray, like, sql } from "@workspace/db";
import { workspaceSecret } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../../env";
import {
  acquireWorkspaceAuditLocks,
  recordAuditEvent,
} from "../../audit/service";
import { decryptWorkspaceSecret } from "../../tools/secrets-vault";
import { upsertSecret } from "../salla/connection";
import { deleteStoreSources } from "../store-sync";
import {
  refreshZidTokens,
  ZID_AUTHORIZATION_SECRET,
  ZID_MANAGER_TOKEN_SECRET,
  ZID_REFRESH_AFTER_MS,
  ZID_REFRESH_MARGIN_MS,
  ZID_REFRESH_TOKEN_SECRET,
  ZID_SECRET_PREFIX,
  ZID_SOURCE_INTEGRATION,
  ZID_STORE_ID_SECRET,
  ZID_TOKEN_EXPIRES_AT_SECRET,
  ZID_TOKEN_ISSUED_AT_SECRET,
  zidStoreMarker,
} from "./service";

import type { AuditTx } from "../../audit/service";
import type { ZidClientConfig, ZidCredentials, ZidTokens } from "./service";

/**
 * A workspace's Zid connection (issue #100), kept in the secrets vault: the
 * token set, the store id and the store marker webhooks are routed by.
 */

export interface ZidAppConfig extends ZidClientConfig {
  baseUrl: string;
}

export const ZID_CALLBACK_PATH = "/api/integrations/zid/callback";
export const ZID_WEBHOOK_PATH = "/api/integrations/zid/webhook";

const unconfigured = () =>
  new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
    code: "zid.unconfigured",
    message: "Zid app credentials are not configured",
  });

/** Whether the Zid app credentials are set (the dashboard card says so). */
export function isZidConfigured(): boolean {
  return Boolean(
    env.ZID_CLIENT_ID &&
    env.ZID_CLIENT_SECRET &&
    env.ZID_WEBHOOK_SECRET &&
    env.URL,
  );
}

/** What a token refresh needs (the worker may have no public URL). */
export function getZidClientCredentials(): ZidClientConfig & {
  redirectUri?: string;
} {
  if (!env.ZID_CLIENT_ID || !env.ZID_CLIENT_SECRET) throw unconfigured();
  return {
    clientId: env.ZID_CLIENT_ID,
    clientSecret: env.ZID_CLIENT_SECRET,
    ...(env.URL
      ? { redirectUri: `${env.URL.replace(/\/+$/, "")}${ZID_CALLBACK_PATH}` }
      : {}),
  };
}

/** What an install needs: the credentials and the callback's base URL. */
export function getZidConfig(): ZidAppConfig {
  if (!env.ZID_CLIENT_ID || !env.ZID_CLIENT_SECRET || !env.URL) {
    throw unconfigured();
  }
  return {
    clientId: env.ZID_CLIENT_ID,
    clientSecret: env.ZID_CLIENT_SECRET,
    baseUrl: env.URL.replace(/\/+$/, ""),
  };
}

export async function storeZidTokens(
  tx: AuditTx,
  workspaceId: string,
  tokens: ZidTokens,
  userId?: string,
): Promise<void> {
  const values: [string, string][] = [
    [ZID_AUTHORIZATION_SECRET, tokens.authorization],
    [ZID_MANAGER_TOKEN_SECRET, tokens.managerToken],
    [ZID_REFRESH_TOKEN_SECRET, tokens.refreshToken],
    [ZID_TOKEN_EXPIRES_AT_SECRET, String(tokens.expiresAt)],
    [ZID_TOKEN_ISSUED_AT_SECRET, String(tokens.issuedAt)],
  ];
  for (const [name, value] of values) {
    await upsertSecret(tx, { workspaceId, name, value, userId });
  }
}

/** Serialises Zid token refreshes of one workspace (refresh tokens are single-use). */
export async function lockZidWorkspaceTokens(tx: AuditTx, workspaceId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`zid:${workspaceId}`}))`,
  );
}

/**
 * Serialises connects and uninstalls of one Zid store across workspaces.
 * Taken before any workspace's token lock, never after one.
 */
export async function lockZidStore(tx: AuditTx, storeId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`zid-store:${storeId}`}))`,
  );
}

export interface ZidStoreOwner {
  workspaceId: string;
  connectedAt: Date;
}

/**
 * The workspace connected to the store (one at most, by the unique marker
 * index). `share` locks the marker row: a removal in flight is waited for,
 * and then there is no owner. A reconnect deletes the marker and creates
 * it again; the locking read skips the deleted row, and its snapshot
 * predates the new one, so it reads once more.
 */
export async function findZidStoreOwners(
  executor: typeof db | AuditTx,
  storeId: string,
  options: { share?: boolean } = {},
): Promise<ZidStoreOwner[]> {
  const read = () => {
    const query = executor
      .select({
        workspaceId: workspaceSecret.workspaceId,
        connectedAt: workspaceSecret.createdAt,
      })
      .from(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.name, zidStoreMarker(storeId)),
          // The unique index's predicate, so the lookup can use that index.
          like(workspaceSecret.name, `${zidStoreMarker("")}%`),
        ),
      )
      .orderBy(workspaceSecret.workspaceId);
    return options.share ? query.for("share") : query;
  };
  const owners = await read();
  return owners.length === 0 && options.share ? read() : owners;
}

/**
 * The store's owners once their token locks (and `alsoLock`'s) are held,
 * taken in one order, read again under those locks: a workspace that moved
 * to another store meanwhile no longer holds this one and is left alone.
 * Runs under the store's lock (lockZidStore).
 */
export async function lockZidStoreOwners(
  tx: AuditTx,
  storeId: string,
  alsoLock?: string,
): Promise<ZidStoreOwner[]> {
  const locked = new Set(
    (await findZidStoreOwners(tx, storeId)).map((owner) => owner.workspaceId),
  );
  if (alsoLock) locked.add(alsoLock);
  for (const id of [...locked].sort()) {
    await lockZidWorkspaceTokens(tx, id);
  }
  return (await findZidStoreOwners(tx, storeId)).filter((owner) =>
    locked.has(owner.workspaceId),
  );
}

interface StoredZidTokens extends ZidCredentials {
  refreshToken: string;
  expiresAt: number;
  issuedAt: number;
}

async function readZidTokens(
  executor: Pick<AuditTx, "select">,
  workspaceId: string,
): Promise<StoredZidTokens> {
  const rows = await executor
    .select()
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        inArray(workspaceSecret.name, [
          ZID_AUTHORIZATION_SECRET,
          ZID_MANAGER_TOKEN_SECRET,
          ZID_REFRESH_TOKEN_SECRET,
          ZID_TOKEN_EXPIRES_AT_SECRET,
          ZID_TOKEN_ISSUED_AT_SECRET,
          ZID_STORE_ID_SECRET,
        ]),
      ),
    );
  const values = new Map(
    rows.map((row) => [
      row.name,
      decryptWorkspaceSecret(row.workspaceId, row.name, row.encryptedValue),
    ]),
  );
  const authorization = values.get(ZID_AUTHORIZATION_SECRET);
  const managerToken = values.get(ZID_MANAGER_TOKEN_SECRET);
  const refreshToken = values.get(ZID_REFRESH_TOKEN_SECRET);
  const storeId = values.get(ZID_STORE_ID_SECRET);
  if (!authorization || !managerToken || !refreshToken || !storeId) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "zid.not_connected",
      message: "Zid is not connected for this workspace",
    });
  }
  return {
    authorization,
    managerToken,
    refreshToken,
    storeId,
    expiresAt: Number(values.get(ZID_TOKEN_EXPIRES_AT_SECRET) ?? 0),
    issuedAt: Number(values.get(ZID_TOKEN_ISSUED_AT_SECRET) ?? 0),
  };
}

/** When the workspace connected Zid (no decryption), or null. */
export async function zidConnectedAt(
  workspaceId: string,
): Promise<Date | null> {
  const [row] = await db
    .select({ createdAt: workspaceSecret.createdAt })
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        eq(workspaceSecret.name, ZID_AUTHORIZATION_SECRET),
      ),
    )
    .limit(1);
  return row?.createdAt ?? null;
}

/** Whether the workspace has a Zid connection (no decryption). */
export async function isZidConnected(workspaceId: string): Promise<boolean> {
  return (await zidConnectedAt(workspaceId)) !== null;
}

/**
 * Fresh: the access tokens do not expire within the margin, and the
 * refresh token is young enough to be kept (it dies a year after issue).
 */
export const isZidFresh = (
  tokens: { expiresAt: number; issuedAt: number },
  now: number = Date.now(),
) =>
  tokens.expiresAt - now > ZID_REFRESH_MARGIN_MS &&
  now - tokens.issuedAt < ZID_REFRESH_AFTER_MS;

const toCredentials = (tokens: StoredZidTokens): ZidCredentials => ({
  authorization: tokens.authorization,
  managerToken: tokens.managerToken,
  storeId: tokens.storeId,
});

async function refreshAndStore(
  tx: AuditTx,
  workspaceId: string,
  locked: StoredZidTokens,
): Promise<ZidCredentials> {
  const tokens = await refreshZidTokens({
    refreshToken: locked.refreshToken,
    ...getZidClientCredentials(),
  });
  await storeZidTokens(tx, workspaceId, tokens);
  return {
    authorization: tokens.authorization,
    managerToken: tokens.managerToken,
    storeId: locked.storeId,
  };
}

/**
 * Valid credentials for the workspace's store. Fresh tokens are read
 * without a lock; old ones are refreshed under a per-workspace lock and
 * re-read after locking, so only one request ever spends the single-use
 * refresh token and the new set is stored in the same transaction.
 */
export async function getZidCredentials(
  workspaceId: string,
): Promise<ZidCredentials> {
  const current = await readZidTokens(db, workspaceId);
  if (isZidFresh(current)) return toCredentials(current);

  return db.transaction(async (tx) => {
    await lockZidWorkspaceTokens(tx, workspaceId);
    const locked = await readZidTokens(tx, workspaceId);
    if (isZidFresh(locked)) return toCredentials(locked);
    return refreshAndStore(tx, workspaceId, locked);
  });
}

/**
 * New credentials after Zid rejected `rejected` before its expiry. Under
 * the same lock as getZidCredentials: tokens another request stored
 * meanwhile are used as they are, so the refresh token is spent once.
 */
export async function refreshZidCredentials(
  workspaceId: string,
  rejected: Pick<ZidCredentials, "authorization">,
): Promise<ZidCredentials> {
  return db.transaction(async (tx) => {
    await lockZidWorkspaceTokens(tx, workspaceId);
    const locked = await readZidTokens(tx, workspaceId);
    if (locked.authorization !== rejected.authorization) {
      return toCredentials(locked);
    }
    return refreshAndStore(tx, workspaceId, locked);
  });
}

/** The store's credentials without refreshing (uninstall checks). */
export async function readZidCredentials(
  workspaceId: string,
): Promise<ZidCredentials | null> {
  try {
    return toCredentials(await readZidTokens(db, workspaceId));
  } catch {
    return null;
  }
}

export async function deleteZidSecrets(tx: AuditTx, workspaceId: string) {
  await tx.delete(workspaceSecret).where(
    and(
      eq(workspaceSecret.workspaceId, workspaceId),
      // The prefix holds no LIKE wildcards (`_`, `%`).
      like(workspaceSecret.name, `${ZID_SECRET_PREFIX}%`),
    ),
  );
}

/**
 * Whether the workspace is connected to a store other than `storeId` (by
 * its store marker), whose catalog must not stay behind.
 */
export async function isConnectedToOtherZidStore(
  tx: AuditTx,
  workspaceId: string,
  storeId: string,
): Promise<boolean> {
  const markers = await tx
    .select({ name: workspaceSecret.name })
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        // The marker prefix holds no LIKE wildcards (`_`, `%`).
        like(workspaceSecret.name, `${zidStoreMarker("")}%`),
      ),
    );
  const current = zidStoreMarker(storeId);
  return markers.some((row) => row.name !== current);
}

export interface RemovedZidData {
  sources: number;
}

/**
 * Ends the workspace's Zid connection: its vault rows and the knowledge
 * sources synced from the store (chunks, jobs and re-sync requests
 * cascade). Runs inside the caller's transaction, under the token lock.
 * The vault rows go first: a webhook holding the store's marker is waited
 * for, and one that comes after finds no workspace.
 */
export async function removeZidConnection(
  tx: AuditTx,
  workspaceId: string,
): Promise<RemovedZidData> {
  await lockZidWorkspaceTokens(tx, workspaceId);
  await deleteZidSecrets(tx, workspaceId);
  const sources = await deleteStoreSources(
    tx,
    workspaceId,
    ZID_SOURCE_INTEGRATION,
  );
  return { sources };
}

/** A workspace that lost the store to the one connecting it now. */
export interface ZidStoreTakeover {
  workspaceId: string;
  removed: RemovedZidData;
}

/**
 * Before `workspaceId` connects the store: a store is connected to one
 * workspace, the one that connected it last, so any other workspace holding
 * it loses the connection and its synced catalog. Runs under the store's
 * lock (lockZidStore), and leaves the token locks of every workspace
 * involved held, taken in one order. Audits nothing: the connect records
 * the takeovers with `recordZidStoreTakeovers`, once its own writes are
 * done.
 */
export async function takeOverZidStore(
  tx: AuditTx,
  workspaceId: string,
  storeId: string,
): Promise<ZidStoreTakeover[]> {
  const others = (await lockZidStoreOwners(tx, storeId, workspaceId))
    .map((owner) => owner.workspaceId)
    .filter((id) => id !== workspaceId);
  const takeovers: ZidStoreTakeover[] = [];
  for (const other of others) {
    takeovers.push({
      workspaceId: other,
      removed: await removeZidConnection(tx, other),
    });
  }
  return takeovers;
}

/**
 * The connect's audit events in the workspaces it took the store from,
 * naming neither the new workspace nor who connected it. Takes the audit
 * chains of `workspaceId` and of those workspaces first, in one order:
 * another takeover (of any store, shop or Page) may audit the same
 * workspaces the other way round (#692). Call it after the connect's other
 * writes, before its trial claim (which locks the workspace's row, #736)
 * and its own audit event.
 */
export async function recordZidStoreTakeovers(
  tx: AuditTx,
  workspaceId: string,
  takeovers: ZidStoreTakeover[],
): Promise<void> {
  await acquireWorkspaceAuditLocks(tx, [
    workspaceId,
    ...takeovers.map((takeover) => takeover.workspaceId),
  ]);
  for (const takeover of takeovers) {
    await recordAuditEvent(
      {
        workspaceId: takeover.workspaceId,
        actorType: "system",
        action: "integration.zid_disconnected",
        resourceType: "integration",
        resourceId: takeover.workspaceId,
        diff: { reason: "connected_elsewhere", ...takeover.removed },
      },
      tx,
    );
  }
}
