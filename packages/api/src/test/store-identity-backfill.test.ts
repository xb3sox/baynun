/**
 * Issue #693: stores connected before #690 have no `store_identity` row, so
 * they cannot claim a Founding-50 seat. The backfill records the stored,
 * OAuth-proven Salla, Zid and Shopify ids and re-verifies WhatsApp numbers
 * with Graph, and never touches a trial. Graph is a fake behind the safe
 * HTTP client (never the network). The seat claim itself is covered in
 * `founding-checkout.test.ts`, which owns the global seats.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { eq, inArray } from "@workspace/db";
import {
  agent,
  channelConnection,
  organization,
  shopifyConnection,
  storeIdentity,
  trialRedemption,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type { SafeHttpDeps } from "../modules/core/safe-http";

const { graph, vault } = vi.hoisted(() => ({
  graph: {
    /** Numbers each access token controls: phone number id → display. */
    tokens: new Map<string, Map<string, string>>(),
    requests: 0,
  },
  /** Set to make the vault act as if no key material were configured. */
  vault: { isUnconfigured: false },
}));

vi.mock("../modules/tools/secrets-vault", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/tools/secrets-vault")>();
  return {
    ...actual,
    encryptWorkspaceSecret: (
      ...args: Parameters<typeof actual.encryptWorkspaceSecret>
    ) => {
      if (vault.isUnconfigured) {
        throw new Error("Secrets encryption key material is not configured");
      }
      return actual.encryptWorkspaceSecret(...args);
    },
  };
});

vi.mock("../modules/core/safe-http", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/core/safe-http")>();
  return {
    ...actual,
    safeHttpRequest: async (
      input: { url: string; method: string; headers?: Record<string, string> },
      _deps?: SafeHttpDeps,
    ) => {
      graph.requests += 1;
      const url = new URL(input.url);
      const answer = (status: number, body: unknown) => ({
        url: input.url,
        status,
        headers: { "content-type": "application/json" },
        bodyBuffer: Buffer.from(JSON.stringify(body)),
        pinnedAddress: "157.240.0.35",
      });
      const id = url.pathname.split("/")[2] ?? "";
      const token = (input.headers?.authorization ?? "").replace(
        /^Bearer /,
        "",
      );
      const display = graph.tokens.get(token)?.get(id);
      if (url.host !== "graph.facebook.com" || display === undefined) {
        return answer(401, { error: { code: 190, message: "Invalid" } });
      }
      return answer(200, { display_phone_number: display, id });
    },
  };
});

const { backfillStoreIdentities, isVaultKeyMismatch } =
  await import("../modules/billing/store-identity-backfill");
const { hashTrialIdentity } = await import("../modules/billing/trial-identity");
const { upsertSecret } =
  await import("../modules/integrations/salla/connection");
const { SALLA_MERCHANT_ID_SECRET, sallaMerchantMarker } =
  await import("../modules/integrations/salla/service");
const { ZID_STORE_ID_SECRET, zidStoreMarker } =
  await import("../modules/integrations/zid/service");
const { encryptConnectionSecret } = await import("../modules/whatsapp/service");

const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY_MS = 24 * 3600 * 1000;
const orgIds: string[] = [];

/** A Meta-style numeric id no earlier run used. */
const freshId = () =>
  `${Date.now()}${Math.floor(Math.random() * 1_000_000)
    .toString()
    .padStart(6, "0")}`;

/** A workspace in a running trial, as before #690. */
const trialWorkspace = async (label: string) => {
  const id = `sib-${label}-${RUN_ID}`;
  orgIds.push(id);
  await db.insert(organization).values({
    id,
    name: id,
    slug: id,
    createdAt: new Date(),
    trialEndsAt: new Date(Date.now() + 10 * DAY_MS),
  });
  return id;
};

const hashesOf = async (workspaceId: string) =>
  (
    await db
      .select({ hash: storeIdentity.identityHash })
      .from(storeIdentity)
      .where(eq(storeIdentity.workspaceId, workspaceId))
  )
    .map((row) => row.hash)
    .sort();

const connectSalla = async (workspaceId: string, merchantId: string) =>
  db.transaction(async (tx) => {
    for (const name of [
      SALLA_MERCHANT_ID_SECRET,
      sallaMerchantMarker(merchantId),
    ]) {
      await upsertSecret(tx, { workspaceId, name, value: merchantId });
    }
  });

const connectZid = async (workspaceId: string, storeId: string) =>
  db.transaction(async (tx) => {
    for (const name of [ZID_STORE_ID_SECRET, zidStoreMarker(storeId)]) {
      await upsertSecret(tx, { workspaceId, name, value: storeId });
    }
  });

const connectWhatsApp = async (
  workspaceId: string,
  input: {
    phoneNumberId: string;
    accessToken?: string;
    sandbox?: boolean;
    /** Encrypt the token for another connection: it will not decrypt. */
    isUndecryptable?: boolean;
  },
) => {
  const [row] = await db
    .insert(agent)
    .values({
      workspaceId,
      name: `Agent ${input.phoneNumberId}`,
      slug: `a-${input.phoneNumberId}`,
    })
    .returning({ id: agent.id });
  const id = crypto.randomUUID();
  await db.insert(channelConnection).values({
    id,
    workspaceId,
    agentId: row!.id,
    status: "connected",
    phoneNumberId: input.phoneNumberId,
    sandbox: input.sandbox ?? false,
    accessTokenEncrypted: input.accessToken
      ? encryptConnectionSecret(
          workspaceId,
          input.isUndecryptable ? crypto.randomUUID() : id,
          "access_token",
          input.accessToken,
        )
      : null,
  });
};

const ws: Record<string, string> = {};
const ids = {
  salla: freshId(),
  zid: freshId(),
  shop: `sib-${RUN_ID}.myshopify.com`,
  phone: freshId(),
  refused: freshId(),
  tokenless: freshId(),
  sandbox: freshId(),
};
const E164 = "+966500000693";

beforeAll(async () => {
  ws.salla = await trialWorkspace("salla");
  ws.zid = await trialWorkspace("zid");
  ws.shopify = await trialWorkspace("shopify");
  ws.whatsapp = await trialWorkspace("whatsapp");
  ws.unverified = await trialWorkspace("unverified");
  ws.other = await trialWorkspace("other");

  await connectSalla(ws.salla, ids.salla);
  await connectZid(ws.zid, ids.zid);
  await db
    .insert(shopifyConnection)
    .values({ workspaceId: ws.shopify, shop: ids.shop });
  graph.tokens.set(
    `token-${RUN_ID}`,
    new Map([[ids.phone, "+966 50 000 0693"]]),
  );
  await connectWhatsApp(ws.whatsapp, {
    phoneNumberId: ids.phone,
    accessToken: `token-${RUN_ID}`,
  });
  await connectWhatsApp(ws.unverified, {
    phoneNumberId: ids.refused,
    accessToken: `revoked-${RUN_ID}`,
  });
  await connectWhatsApp(ws.unverified, { phoneNumberId: ids.tokenless });
  await connectWhatsApp(ws.unverified, {
    phoneNumberId: ids.sandbox,
    accessToken: `token-${RUN_ID}`,
    sandbox: true,
  });
  // The Salla store already redeemed a trial elsewhere: the connect path
  // would end the Salla workspace's trial; the backfill must not.
  await db.insert(trialRedemption).values({
    identityHash: hashTrialIdentity({ kind: "salla", id: ids.salla }),
    workspaceId: ws.other,
    redeemedAt: new Date(),
  });
});

afterAll(async () => {
  await db
    .delete(trialRedemption)
    .where(inArray(trialRedemption.workspaceId, orgIds));
  await db.delete(organization).where(inArray(organization.id, orgIds));
});

describe("store_identity backfill (#693)", () => {
  it("records proven stores, skips and counts the rest, touches no trial", async () => {
    const trialsBefore = await db
      .select({ id: organization.id, trialEndsAt: organization.trialEndsAt })
      .from(organization)
      .where(inArray(organization.id, orgIds))
      .orderBy(organization.id);
    const redemptionsBefore = await db
      .select()
      .from(trialRedemption)
      .where(inArray(trialRedemption.workspaceId, orgIds));

    const result = await backfillStoreIdentities({ workspaceIds: orgIds });

    expect(result).toEqual({
      connections: 7,
      recorded: 5,
      alreadyRecorded: 0,
      tokensRead: 2,
      skipped: { sandbox: 1, noToken: 1, decryptFailed: 0, notVerified: 1 },
    });
    expect(await hashesOf(ws.salla!)).toEqual([
      hashTrialIdentity({ kind: "salla", id: ids.salla }),
    ]);
    expect(await hashesOf(ws.zid!)).toEqual([
      hashTrialIdentity({ kind: "zid", id: ids.zid }),
    ]);
    expect(await hashesOf(ws.shopify!)).toEqual([
      hashTrialIdentity({ kind: "shopify", id: ids.shop }),
    ]);
    expect(await hashesOf(ws.whatsapp!)).toEqual(
      [
        hashTrialIdentity({ kind: "whatsapp", id: ids.phone }),
        hashTrialIdentity({ kind: "whatsapp_phone", id: E164 }),
      ].sort(),
    );
    expect(await hashesOf(ws.unverified!)).toEqual([]);

    // Billing state as it was: no trial ended, no redemption added.
    expect(
      await db
        .select({ id: organization.id, trialEndsAt: organization.trialEndsAt })
        .from(organization)
        .where(inArray(organization.id, orgIds))
        .orderBy(organization.id),
    ).toEqual(trialsBefore);
    expect(
      await db
        .select()
        .from(trialRedemption)
        .where(inArray(trialRedemption.workspaceId, orgIds)),
    ).toEqual(redemptionsBefore);
  });

  it("adds nothing when run again, and asks Graph only for unrecorded numbers", async () => {
    const rowsBefore = await db
      .select()
      .from(storeIdentity)
      .where(inArray(storeIdentity.workspaceId, orgIds))
      .orderBy(storeIdentity.workspaceId, storeIdentity.identityHash);
    const requestsBefore = graph.requests;

    const result = await backfillStoreIdentities({ workspaceIds: orgIds });

    expect(result).toEqual({
      connections: 7,
      recorded: 0,
      alreadyRecorded: 4,
      tokensRead: 1,
      skipped: { sandbox: 1, noToken: 1, decryptFailed: 0, notVerified: 1 },
    });
    // Only the refused number is asked again; the recorded one is not.
    expect(graph.requests - requestsBefore).toBe(1);
    expect(
      await db
        .select()
        .from(storeIdentity)
        .where(inArray(storeIdentity.workspaceId, orgIds))
        .orderBy(storeIdentity.workspaceId, storeIdentity.identityHash),
    ).toEqual(rowsBefore);
  });

  it("counts tokens that do not decrypt apart, and flags a wrong vault key", async () => {
    const workspaceId = await trialWorkspace("undecryptable");
    await connectWhatsApp(workspaceId, {
      phoneNumberId: freshId(),
      accessToken: `token-${RUN_ID}`,
      isUndecryptable: true,
    });
    const requestsBefore = graph.requests;

    const result = await backfillStoreIdentities({
      workspaceIds: [workspaceId],
    });

    expect(result).toEqual({
      connections: 1,
      recorded: 0,
      alreadyRecorded: 0,
      tokensRead: 1,
      skipped: { sandbox: 0, noToken: 0, decryptFailed: 1, notVerified: 0 },
    });
    expect(isVaultKeyMismatch(result)).toBe(true);
    expect(graph.requests).toBe(requestsBefore);
    expect(await hashesOf(workspaceId)).toEqual([]);
    // Some tokens decrypt: not a wrong key, just unreadable rows.
    expect(
      isVaultKeyMismatch({
        ...result,
        tokensRead: 2,
      }),
    ).toBe(false);
  });

  it("fails before writing anything without usable vault key material", async () => {
    const workspaceId = await trialWorkspace("novault");
    await db
      .insert(shopifyConnection)
      .values({ workspaceId, shop: `sib-novault-${RUN_ID}.myshopify.com` });
    vault.isUnconfigured = true;
    try {
      await expect(
        backfillStoreIdentities({ workspaceIds: [workspaceId] }),
      ).rejects.toThrow(/not configured/);
    } finally {
      vault.isUnconfigured = false;
    }
    expect(await hashesOf(workspaceId)).toEqual([]);
  });
});
