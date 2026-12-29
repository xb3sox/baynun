import { fillSeatIdentity } from "@workspace/billing-web/server";
import { and, eq, inArray, like } from "@workspace/db";
import {
  channelConnection,
  shopifyConnection,
  storeIdentity,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { sallaMerchantMarker } from "../integrations/salla/service";
import { zidStoreMarker } from "../integrations/zid/service";
import { encryptWorkspaceSecret } from "../tools/secrets-vault";
import { verifyWhatsAppNumber } from "../whatsapp/graph-provider";
import { decryptAccessToken } from "../whatsapp/outbox";
import { hashTrialIdentity, recordStoreIdentities } from "./trial-identity";

import type { TrialIdentity } from "./trial-identity";

/**
 * Backfill for stores connected before #690 (issue #693): records the
 * `store_identity` rows the connect flows now write, so those stores can
 * claim a Founding-50 seat without reconnecting. Salla and Zid stores are
 * read from their name-only markers and Shopify shops from
 * `shopify_connection` (all proven by OAuth at connect); a live WhatsApp
 * number is re-verified with Graph using its stored token.
 *
 * Only inserts `store_identity` rows and gives a granted seat without an
 * identity one of them (`recordStoreIdentities`, #1033): never the trial
 * claim, so no trial ends and no redemption is written. Idempotent:
 * a recorded identity is kept, and a recorded WhatsApp number is not asked
 * of Graph again. Logs and returns counts only, never ids or tokens.
 */

export interface StoreIdentityBackfillResult {
  /** Store connections looked at. */
  connections: number;
  /** New `store_identity` rows. */
  recorded: number;
  /** Connections whose identities were all recorded already. */
  alreadyRecorded: number;
  /** Stored WhatsApp tokens this run tried to decrypt. */
  tokensRead: number;
  /** WhatsApp connections that could not be (re-)verified. */
  skipped: {
    /** A test number: never a store identity. */
    sandbox: number;
    /** No stored token. */
    noToken: number;
    /** A stored token that does not decrypt with this vault key. */
    decryptFailed: number;
    /** Graph refused the token or the number. */
    notVerified: number;
  };
}

export interface StoreIdentityBackfillOptions {
  executor?: Database;
  /** Only these workspaces (default: every workspace). */
  workspaceIds?: string[];
  now?: Date;
}

type Database = typeof db;

/**
 * Every token read failed to decrypt: the vault key is not the one the
 * tokens were stored under (e.g. a wrong `SECRETS_ENCRYPTION_KEY`).
 */
export const isVaultKeyMismatch = (result: StoreIdentityBackfillResult) =>
  result.tokensRead > 0 && result.skipped.decryptFailed === result.tokensRead;

interface ProvenStore {
  workspaceId: string;
  identities: TrialIdentity[];
}

export async function backfillStoreIdentities(
  options: StoreIdentityBackfillOptions = {},
): Promise<StoreIdentityBackfillResult> {
  const { executor = db, workspaceIds, now = new Date() } = options;
  const result: StoreIdentityBackfillResult = {
    connections: 0,
    recorded: 0,
    alreadyRecorded: 0,
    tokensRead: 0,
    skipped: { sandbox: 0, noToken: 0, decryptFailed: 0, notVerified: 0 },
  };
  if (workspaceIds?.length === 0) return result;
  // Fails loudly, before anything is written, without usable vault key
  // material: otherwise every stored token would count as unreadable.
  encryptWorkspaceSecret("store-identity-backfill", "vault-check", "ok");

  const record = async (store: ProvenStore) => {
    const inserted = await executor.transaction((tx) =>
      recordStoreIdentities(tx, store.workspaceId, store.identities, now),
    );
    result.recorded += inserted;
    if (inserted === 0) result.alreadyRecorded += 1;
  };

  for (const store of await oauthStores(executor, workspaceIds)) {
    result.connections += 1;
    await record(store);
  }

  const numbers = await executor
    .select()
    .from(channelConnection)
    .where(
      and(
        eq(channelConnection.type, "whatsapp"),
        workspaceIds
          ? inArray(channelConnection.workspaceId, workspaceIds)
          : undefined,
      ),
    )
    .orderBy(channelConnection.workspaceId, channelConnection.id);
  for (const connection of numbers) {
    result.connections += 1;
    if (connection.sandbox) {
      result.skipped.sandbox += 1;
      continue;
    }
    // The connect flow records the number id and its E.164 number together:
    // once the id is there, Graph is not asked again.
    const [known] = await executor
      .select({ hash: storeIdentity.identityHash })
      .from(storeIdentity)
      .where(
        and(
          eq(storeIdentity.workspaceId, connection.workspaceId),
          eq(
            storeIdentity.identityHash,
            hashTrialIdentity({
              kind: "whatsapp",
              id: connection.phoneNumberId,
            }),
          ),
        ),
      )
      .limit(1);
    if (known) {
      // Recorded before its seat was granted, or before seats took one.
      await executor.transaction((tx) =>
        fillSeatIdentity(tx, connection.workspaceId),
      );
      result.alreadyRecorded += 1;
      continue;
    }
    if (!connection.accessTokenEncrypted) {
      result.skipped.noToken += 1;
      continue;
    }
    result.tokensRead += 1;
    const accessToken = decryptAccessToken(connection);
    if (!accessToken) {
      result.skipped.decryptFailed += 1;
      continue;
    }
    // Outside any transaction: no network call holds one.
    const verified = await verifyWhatsAppNumber({
      phoneNumberId: connection.phoneNumberId,
      accessToken,
    });
    if (!verified) {
      result.skipped.notVerified += 1;
      continue;
    }
    await record({
      workspaceId: connection.workspaceId,
      identities: [
        { kind: "whatsapp", id: verified.phoneNumberId },
        ...(verified.e164
          ? [{ kind: "whatsapp_phone" as const, id: verified.e164 }]
          : []),
      ],
    });
  }
  return result;
}

/**
 * Salla and Zid stores by their markers (the store id is in the name; one
 * workspace per store), and Shopify shops by their connection row.
 */
async function oauthStores(
  executor: Database,
  workspaceIds: string[] | undefined,
): Promise<ProvenStore[]> {
  const inWorkspaces = workspaceIds
    ? inArray(workspaceSecret.workspaceId, workspaceIds)
    : undefined;
  const markers = [
    { kind: "salla" as const, prefix: sallaMerchantMarker("") },
    { kind: "zid" as const, prefix: zidStoreMarker("") },
  ];
  const stores: ProvenStore[] = [];
  for (const { kind, prefix } of markers) {
    const rows = await executor
      .select({
        workspaceId: workspaceSecret.workspaceId,
        name: workspaceSecret.name,
      })
      .from(workspaceSecret)
      .where(and(like(workspaceSecret.name, `${prefix}%`), inWorkspaces))
      .orderBy(workspaceSecret.workspaceId, workspaceSecret.name);
    for (const row of rows) {
      const id = row.name.slice(prefix.length);
      if (id)
        stores.push({
          workspaceId: row.workspaceId,
          identities: [{ kind, id }],
        });
    }
  }
  const shops = await executor
    .select({
      workspaceId: shopifyConnection.workspaceId,
      shop: shopifyConnection.shop,
    })
    .from(shopifyConnection)
    .where(
      workspaceIds
        ? inArray(shopifyConnection.workspaceId, workspaceIds)
        : undefined,
    )
    .orderBy(shopifyConnection.workspaceId);
  for (const row of shops) {
    stores.push({
      workspaceId: row.workspaceId,
      identities: [{ kind: "shopify", id: row.shop }],
    });
  }
  return stores;
}
