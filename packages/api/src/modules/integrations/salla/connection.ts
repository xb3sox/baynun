import { and, eq, inArray, like, sql } from "@workspace/db";
import {
  dataSource,
  ingestionJob,
  sallaStoreEvent,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../../env";
import {
  acquireWorkspaceAuditLocks,
  recordAuditEvent,
} from "../../audit/service";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../../tools/secrets-vault";
import {
  refreshSallaTokens,
  SALLA_ACCESS_TOKEN_SECRET,
  SALLA_REFRESH_MARGIN_MS,
  SALLA_REFRESH_TOKEN_SECRET,
  SALLA_SECRET_PREFIX,
  SALLA_SOURCE_INTEGRATION,
  SALLA_TOKEN_EXPIRES_AT_SECRET,
  sallaMerchantMarker,
} from "./service";

import type { AuditTx } from "../../audit/service";
import type { SallaTokens } from "./service";

/**
 * A workspace's Salla connection, kept in the secrets vault: the token pair,
 * the merchant id and the merchant marker webhooks are routed by.
 */

export interface SallaClientCredentials {
  clientId: string;
  clientSecret: string;
}

export interface SallaAppConfig extends SallaClientCredentials {
  baseUrl: string;
}

const unconfigured = () =>
  new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
    code: "salla.unconfigured",
    message: "Salla app credentials are not configured",
  });

/** Whether the Salla app credentials are set (the dashboard card says so). */
export function isSallaConfigured(): boolean {
  return Boolean(env.SALLA_CLIENT_ID && env.SALLA_CLIENT_SECRET && env.URL);
}

/** What a token refresh needs (the worker has no public URL). */
export function getSallaClientCredentials(): SallaClientCredentials {
  if (!env.SALLA_CLIENT_ID || !env.SALLA_CLIENT_SECRET) throw unconfigured();
  return {
    clientId: env.SALLA_CLIENT_ID,
    clientSecret: env.SALLA_CLIENT_SECRET,
  };
}

/** What an install needs: the credentials and the callback's base URL. */
export function getSallaConfig(): SallaAppConfig {
  const credentials = getSallaClientCredentials();
  if (!env.URL) throw unconfigured();
  return { ...credentials, baseUrl: env.URL.replace(/\/+$/, "") };
}

export async function upsertSecret(
  tx: AuditTx,
  input: { workspaceId: string; name: string; value: string; userId?: string },
): Promise<void> {
  const encryptedValue = encryptWorkspaceSecret(
    input.workspaceId,
    input.name,
    input.value,
  );
  await tx
    .insert(workspaceSecret)
    .values({
      workspaceId: input.workspaceId,
      name: input.name,
      encryptedValue,
      keyVersion: 1,
      createdBy: input.userId,
    })
    .onConflictDoUpdate({
      target: [workspaceSecret.workspaceId, workspaceSecret.name],
      set: {
        encryptedValue,
        keyVersion: sql`${workspaceSecret.keyVersion} + 1`,
      },
    });
}

export async function storeTokens(
  tx: AuditTx,
  workspaceId: string,
  tokens: SallaTokens,
  userId?: string,
): Promise<void> {
  const values: [string, string][] = [
    [SALLA_ACCESS_TOKEN_SECRET, tokens.accessToken],
    [SALLA_REFRESH_TOKEN_SECRET, tokens.refreshToken],
    [SALLA_TOKEN_EXPIRES_AT_SECRET, String(tokens.expiresAt)],
  ];
  for (const [name, value] of values) {
    await upsertSecret(tx, { workspaceId, name, value, userId });
  }
}

/** Serialises Salla token refreshes of one workspace (refresh tokens are single-use). */
export async function lockWorkspaceTokens(tx: AuditTx, workspaceId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`salla:${workspaceId}`}))`,
  );
}

/**
 * Serialises connects and uninstalls of one Salla store across workspaces.
 * Taken before any workspace's token lock, never after one.
 */
export async function lockSallaMerchant(tx: AuditTx, merchantId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`salla-merchant:${merchantId}`}))`,
  );
}

export interface SallaMerchantOwner {
  workspaceId: string;
  connectedAt: Date;
}

/**
 * The workspace connected to the store (one at most, by the unique marker
 * index), with when it connected. `share` locks the marker row: a removal
 * in flight is waited for, and then there is no owner. A reconnect deletes
 * the marker and creates it again; the locking read skips the deleted row,
 * and its snapshot predates the new one, so it reads once more.
 */
export async function findSallaMerchantOwners(
  executor: typeof db | AuditTx,
  merchantId: string,
  options: { share?: boolean } = {},
): Promise<SallaMerchantOwner[]> {
  const read = () => {
    const query = executor
      .select({
        workspaceId: workspaceSecret.workspaceId,
        connectedAt: workspaceSecret.createdAt,
      })
      .from(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.name, sallaMerchantMarker(merchantId)),
          // The unique index's predicate, so the lookup can use that index.
          like(workspaceSecret.name, `${sallaMerchantMarker("")}%`),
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
 * taken in one order. Read again under those locks: a workspace that moved
 * to another store meanwhile (under its own token lock) no longer holds
 * this one, and is left alone. Runs under the store's lock
 * (lockSallaMerchant), so no workspace takes the store meanwhile.
 */
export async function lockSallaMerchantOwners(
  tx: AuditTx,
  merchantId: string,
  alsoLock?: string,
): Promise<SallaMerchantOwner[]> {
  const locked = new Set(
    (await findSallaMerchantOwners(tx, merchantId)).map(
      (owner) => owner.workspaceId,
    ),
  );
  if (alsoLock) locked.add(alsoLock);
  for (const id of [...locked].sort()) {
    await lockWorkspaceTokens(tx, id);
  }
  return (await findSallaMerchantOwners(tx, merchantId)).filter((owner) =>
    locked.has(owner.workspaceId),
  );
}

/**
 * A valid access token for the workspace, refreshed under a per-workspace
 * lock when it expires within the margin. The new pair is committed in the
 * same transaction, so no two requests ever spend the same refresh token.
 */
async function readTokens(
  executor: Pick<AuditTx, "select">,
  workspaceId: string,
): Promise<{ accessToken: string; refreshToken: string; expiresAt: number }> {
  const rows = await executor
    .select()
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        inArray(workspaceSecret.name, [
          SALLA_ACCESS_TOKEN_SECRET,
          SALLA_REFRESH_TOKEN_SECRET,
          SALLA_TOKEN_EXPIRES_AT_SECRET,
        ]),
      ),
    );
  const values = new Map(
    rows.map((row) => [
      row.name,
      decryptWorkspaceSecret(row.workspaceId, row.name, row.encryptedValue),
    ]),
  );
  const accessToken = values.get(SALLA_ACCESS_TOKEN_SECRET);
  const refreshToken = values.get(SALLA_REFRESH_TOKEN_SECRET);
  if (!accessToken || !refreshToken) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "salla.not_connected",
      message: "Salla is not connected for this workspace",
    });
  }
  return {
    accessToken,
    refreshToken,
    expiresAt: Number(values.get(SALLA_TOKEN_EXPIRES_AT_SECRET) ?? 0),
  };
}

/** When the workspace connected Salla (no decryption), or null. */
export async function sallaConnectedAt(
  workspaceId: string,
): Promise<Date | null> {
  const [row] = await db
    .select({ createdAt: workspaceSecret.createdAt })
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        eq(workspaceSecret.name, SALLA_ACCESS_TOKEN_SECRET),
      ),
    )
    .limit(1);
  return row?.createdAt ?? null;
}

/** Whether the workspace has a Salla connection (no decryption). */
export async function isSallaConnected(workspaceId: string): Promise<boolean> {
  return (await sallaConnectedAt(workspaceId)) !== null;
}

const isFresh = (expiresAt: number) =>
  expiresAt - Date.now() > SALLA_REFRESH_MARGIN_MS;

/**
 * A valid access token for the workspace. Fresh tokens are read without a
 * lock; an expiring one is refreshed under a per-workspace lock and re-read
 * after locking, so only one request ever spends the single-use refresh token
 * and the new pair is stored in the same transaction.
 */
export async function getSallaAccessToken(
  workspaceId: string,
): Promise<string> {
  const current = await readTokens(db, workspaceId);
  if (isFresh(current.expiresAt)) {
    return current.accessToken;
  }

  return db.transaction(async (tx) => {
    await lockWorkspaceTokens(tx, workspaceId);
    const locked = await readTokens(tx, workspaceId);
    if (isFresh(locked.expiresAt)) {
      return locked.accessToken;
    }
    const tokens = await refreshSallaTokens({
      refreshToken: locked.refreshToken,
      ...getSallaClientCredentials(),
    });
    await storeTokens(tx, workspaceId, tokens);
    return tokens.accessToken;
  });
}

/**
 * A new access token after Salla rejected `rejectedToken` before its expiry
 * (revoked, or rotated by another request). Under the same lock as
 * getSallaAccessToken: a token another request stored meanwhile is used as
 * is, so the single-use refresh token is spent once.
 */
export async function refreshSallaAccessToken(
  workspaceId: string,
  rejectedToken: string,
): Promise<string> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTokens(tx, workspaceId);
    const locked = await readTokens(tx, workspaceId);
    if (locked.accessToken !== rejectedToken) {
      return locked.accessToken;
    }
    const tokens = await refreshSallaTokens({
      refreshToken: locked.refreshToken,
      ...getSallaClientCredentials(),
    });
    await storeTokens(tx, workspaceId, tokens);
    return tokens.accessToken;
  });
}

export async function deleteSallaSecrets(tx: AuditTx, workspaceId: string) {
  await tx.delete(workspaceSecret).where(
    and(
      eq(workspaceSecret.workspaceId, workspaceId),
      // The prefix holds no LIKE wildcards (`_`, `%`).
      like(workspaceSecret.name, `${SALLA_SECRET_PREFIX}%`),
    ),
  );
}

/** The workspace's knowledge sources synced from Salla. */
export const sallaSourceCondition = (workspaceId: string) =>
  and(
    eq(dataSource.workspaceId, workspaceId),
    sql`${dataSource.metadata}->>'integration' = ${SALLA_SOURCE_INTEGRATION}`,
  );

/**
 * Whether the workspace is connected to a store other than `merchantId`
 * (by its merchant marker), whose catalog and events must not stay behind.
 */
export async function isConnectedToOtherStore(
  tx: AuditTx,
  workspaceId: string,
  merchantId: string,
): Promise<boolean> {
  const markers = await tx
    .select({ name: workspaceSecret.name })
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        // The marker prefix holds no LIKE wildcards (`_`, `%`).
        like(workspaceSecret.name, `${sallaMerchantMarker("")}%`),
      ),
    );
  const current = sallaMerchantMarker(merchantId);
  return markers.some((row) => row.name !== current);
}

export interface RemovedSallaData {
  sources: number;
  events: number;
}

/**
 * Ends the workspace's Salla connection: its vault rows, the knowledge
 * sources synced from the store (chunks and jobs cascade) and the stored
 * store events. Synced sources have no stored files. Runs inside the
 * caller's transaction, under the token lock.
 *
 * The vault rows go first: a webhook holding the store's marker is waited
 * for, and one that comes after finds no workspace. Then the sources' jobs
 * are locked before the sources, the order a sync's writes take them in,
 * so a sync writing its result is waited for instead of deadlocking (its
 * later writes find no job and are dropped).
 */
export async function removeSallaConnection(
  tx: AuditTx,
  workspaceId: string,
): Promise<RemovedSallaData> {
  await lockWorkspaceTokens(tx, workspaceId);
  await deleteSallaSecrets(tx, workspaceId);
  const synced = tx
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(sallaSourceCondition(workspaceId));
  await tx
    .select({ id: ingestionJob.id })
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.workspaceId, workspaceId),
        inArray(ingestionJob.sourceId, synced),
      ),
    )
    .orderBy(ingestionJob.id)
    .for("update");
  await tx
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(sallaSourceCondition(workspaceId))
    .orderBy(dataSource.id)
    .for("update");
  const sources = await tx
    .delete(dataSource)
    .where(sallaSourceCondition(workspaceId))
    .returning({ id: dataSource.id });
  const events = await tx
    .delete(sallaStoreEvent)
    .where(eq(sallaStoreEvent.workspaceId, workspaceId))
    .returning({ id: sallaStoreEvent.id });
  return { sources: sources.length, events: events.length };
}

/** A workspace that lost the store to the one connecting it now. */
export interface SallaMerchantTakeover {
  workspaceId: string;
  removed: RemovedSallaData;
}

/**
 * Before `workspaceId` connects the store: a store is connected to one
 * workspace, the one that connected it last, so any other workspace holding
 * it loses the connection, its synced catalog and its store events. Runs
 * under the store's lock (lockSallaMerchant), and leaves the token locks of
 * every workspace involved held, taken in one order. Audits nothing: the
 * connect records the takeovers with `recordSallaMerchantTakeovers`, once
 * its own writes are done.
 */
export async function takeOverSallaMerchant(
  tx: AuditTx,
  workspaceId: string,
  merchantId: string,
): Promise<SallaMerchantTakeover[]> {
  const others = (await lockSallaMerchantOwners(tx, merchantId, workspaceId))
    .map((owner) => owner.workspaceId)
    .filter((id) => id !== workspaceId);
  const takeovers: SallaMerchantTakeover[] = [];
  for (const other of others) {
    takeovers.push({
      workspaceId: other,
      removed: await removeSallaConnection(tx, other),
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
export async function recordSallaMerchantTakeovers(
  tx: AuditTx,
  workspaceId: string,
  takeovers: SallaMerchantTakeover[],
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
        action: "integration.salla_disconnected",
        resourceType: "integration",
        resourceId: takeover.workspaceId,
        diff: { reason: "connected_elsewhere", ...takeover.removed },
      },
      tx,
    );
  }
}
