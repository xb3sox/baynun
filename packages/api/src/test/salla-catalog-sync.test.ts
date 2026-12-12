import { createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  dataSource,
  documentChunk,
  ingestionJob,
  organization,
  sallaResyncRequest,
  sallaStoreEvent,
  shopifyConnection,
  trialRedemption,
  user,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { holdAuditChains } from "./audit-chain-hold";

import type { SafeHttpDeps } from "../modules/core/safe-http";

/**
 * Salla catalog sync and store webhooks (#99) against the real database and
 * the real worker code. Salla is a fake server behind the safe HTTP client:
 * each access token sees its own store, and every request is recorded.
 */
const { WEBHOOK_SECRET, salla, premium } = vi.hoisted(() => {
  process.env.SALLA_CLIENT_ID = "salla-client-test";
  process.env.SALLA_CLIENT_SECRET = "salla-client-secret-for-tests";
  process.env.SALLA_WEBHOOK_SECRET = "salla-webhook-secret-for-tests";
  return {
    WEBHOOK_SECRET: "salla-webhook-secret-for-tests",
    salla: {
      requests: [] as { url: string; authorization: string }[],
      /** Every request answers this status instead of the store. */
      failWith: 0,
      /** How many of the next store requests answer 401 (a revoked token). */
      failNext: 0,
      /** The token endpoint refuses refreshes (`invalid_grant`). */
      rejectRefresh: false,
      /** What the next OAuth install connects: its token and merchant. */
      install: { accessToken: "", merchantId: "" },
      /** Runs after a products page was read, before it is answered. */
      onProductsRead: undefined as (() => Promise<void>) | undefined,
    },
    premium: new Set<string>(),
  };
});

const STORES: Record<string, { info: unknown; products: unknown[] }> = {
  "access-a": {
    info: {
      name: "Ward",
      domain: "https://ward.example",
      description: "Fresh flowers, same-day delivery in Riyadh.",
      social: { whatsapp: "+966500000001" },
    },
    products: [
      {
        id: 1,
        name: "Rose box",
        status: "sale",
        is_available: true,
        url: "https://ward.example/rose-box/p1",
        description: "<p>Twelve red roses in a gift box.</p>",
        price: { amount: 120, currency: "SAR" },
        sale_price: { amount: 0, currency: "SAR" },
      },
      {
        id: 2,
        name: "Tulip vase",
        status: "out",
        is_available: false,
        url: "https://ward.example/tulip-vase/p2",
        description: "Glass vase with ten tulips.",
        price: { amount: 90, currency: "SAR" },
      },
      {
        id: 3,
        name: "Secret staff bouquet",
        status: "hidden",
        description: "Never shown to customers.",
        price: { amount: 10, currency: "SAR" },
      },
    ],
  },
  "access-b": {
    info: { name: "Oud", domain: "https://oud.example" },
    products: [
      {
        id: 9,
        name: "Cambodi oud oil",
        status: "sale",
        url: "https://oud.example/p9",
        price: { amount: 450, currency: "SAR" },
      },
    ],
  },
};

vi.mock("../modules/core/safe-http", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/core/safe-http")>();
  return {
    ...actual,
    safeHttpRequest: async (
      input: { url: string; headers?: Record<string, string>; body?: string },
      _deps?: SafeHttpDeps,
    ) => {
      const url = new URL(input.url);
      const authorization = input.headers?.authorization ?? "";
      salla.requests.push({ url: input.url, authorization });
      const store = STORES[authorization.replace(/^Bearer /, "")];
      const answer = (status: number, body: unknown) => ({
        url: input.url,
        status,
        headers: { "content-type": "application/json" },
        bodyBuffer: Buffer.from(JSON.stringify(body)),
        pinnedAddress: "104.18.20.10",
      });
      if (url.host === "accounts.salla.sa") {
        if (url.pathname === "/oauth2/token") {
          const form = new URLSearchParams(input.body ?? "");
          if (form.get("grant_type") === "refresh_token") {
            if (salla.rejectRefresh) {
              return answer(400, { error: "invalid_grant" });
            }
            // A new pair for the same store.
            const token = (form.get("refresh_token") ?? "").replace(
              /^refresh-/,
              "",
            );
            return answer(200, {
              access_token: token,
              refresh_token: `refresh-${token}`,
              expires_in: 14 * 24 * 3600,
            });
          }
          return answer(200, {
            access_token: salla.install.accessToken,
            refresh_token: `refresh-${salla.install.accessToken}`,
            expires_in: 14 * 24 * 3600,
          });
        }
        if (url.pathname === "/oauth2/user/info") {
          return answer(200, {
            data: { merchant: { id: Number(salla.install.merchantId) } },
          });
        }
        return answer(404, {});
      }
      if (url.host !== "api.salla.dev") return answer(404, {});
      if (salla.failWith) return answer(salla.failWith, { success: false });
      if (salla.failNext > 0) {
        salla.failNext -= 1;
        return answer(401, { success: false });
      }
      if (!store) return answer(401, { success: false });
      if (url.pathname === "/admin/v2/store/info") {
        return answer(200, { status: 200, success: true, data: store.info });
      }
      if (url.pathname === "/admin/v2/products") {
        const page = answer(200, {
          status: 200,
          success: true,
          data: store.products,
          pagination: {
            count: store.products.length,
            total: store.products.length,
            perPage: 30,
            currentPage: 1,
            totalPages: 1,
            links: [],
          },
        });
        await salla.onProductsRead?.();
        return page;
      }
      return answer(404, {});
    },
  };
});

vi.mock("@workspace/billing/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/billing/server")>();
  return {
    ...actual,
    getCustomersWithPurchasesByReferenceId: async (workspaceId: string) =>
      premium.has(workspaceId)
        ? [{ entitlements: [{ id: "starter", active: true }] }]
        : [],
  };
});

const { appRouter } = await import("../index");
const { encryptWorkspaceSecret } =
  await import("../modules/tools/secrets-vault");
const service = await import("../modules/integrations/salla/service");
const { lockWorkspaceTokens, removeSallaConnection } =
  await import("../modules/integrations/salla/connection");
const { drainSallaResyncRequests, enqueueDueSourceResyncs, nextSyncAt } =
  await import("../modules/knowledge/schedule");
const { publicFailureReason } =
  await import("../modules/knowledge/failure-reason");
const { drainIngestionJobs } = await import("./knowledge-worker");
const { connectShopifyShop } =
  await import("../modules/integrations/shopify/connection");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const MERCHANT_A = `8${Date.now()}`;
const MERCHANT_B = `7${Date.now()}`;
const DAY_MS = 24 * 3600 * 1000;
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `salla-sync-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

const call = (
  actor: Actor,
  path: string,
  init: { method?: string; body?: unknown } = {},
) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

async function createWorkspace(owner: Actor, label: string) {
  const res = await call(owner, "/api/auth/organization/create", {
    body: { name: `Salla ${label}`, slug: `salla-sync-${label}-${RUN_ID}` },
  });
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  // Free plan limits, not the 14-day trial's (#71): no scheduled re-sync.
  await db
    .update(organization)
    .set({ trialEndsAt: null })
    .where(eq(organization.id, id));
  const [row] = await db
    .insert(agent)
    .values({ workspaceId: id, name: `Agent ${label}`, slug: `a-${label}` })
    .returning({ id: agent.id });
  return { orgId: id, agentId: row!.id };
}

async function seedConnection(
  workspaceId: string,
  merchantId: string,
  accessToken: string,
) {
  const values: [string, string][] = [
    [service.SALLA_ACCESS_TOKEN_SECRET, accessToken],
    [service.SALLA_REFRESH_TOKEN_SECRET, `refresh-${accessToken}`],
    [service.SALLA_TOKEN_EXPIRES_AT_SECRET, String(Date.now() + 7 * DAY_MS)],
    [service.SALLA_MERCHANT_ID_SECRET, merchantId],
    [service.sallaMerchantMarker(merchantId), merchantId],
  ];
  await db.insert(workspaceSecret).values(
    values.map(([name, value]) => ({
      workspaceId,
      name,
      encryptedValue: encryptWorkspaceSecret(workspaceId, name, value),
      // Connected an hour ago, so "now" webhooks are after the connection.
      createdAt: new Date(Date.now() - 3600_000),
    })),
  );
}

async function setSecret(workspaceId: string, name: string, value: string) {
  await db
    .update(workspaceSecret)
    .set({ encryptedValue: encryptWorkspaceSecret(workspaceId, name, value) })
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        eq(workspaceSecret.name, name),
      ),
    );
}

const secretNamesOf = async (workspaceId: string) =>
  (
    await db
      .select({ name: workspaceSecret.name })
      .from(workspaceSecret)
      .where(eq(workspaceSecret.workspaceId, workspaceId))
  ).map((row) => row.name);

/** A promise and the function that settles it, to order two transactions. */
function gate(): { opened: Promise<void>; open: () => void } {
  const settle: { resolve?: () => void } = {};
  const opened = new Promise<void>((resolve) => {
    settle.resolve = resolve;
  });
  return { opened, open: () => settle.resolve?.() };
}

/**
 * The workspace moves from one store to another (as a connect does, under
 * its token lock) in a transaction held open until `release`.
 */
async function holdStoreMove(workspaceId: string, from: string, to: string) {
  const moved = gate();
  const release = gate();
  const done = db.transaction(async (tx) => {
    await lockWorkspaceTokens(tx, workspaceId);
    await tx
      .delete(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, workspaceId),
          eq(workspaceSecret.name, service.sallaMerchantMarker(from)),
        ),
      );
    const name = service.sallaMerchantMarker(to);
    await tx.insert(workspaceSecret).values({
      workspaceId,
      name,
      encryptedValue: encryptWorkspaceSecret(workspaceId, name, to),
    });
    moved.open();
    await release.opened;
  });
  await moved.opened;
  return { release: release.open, done };
}

const activeJobsOf = (sourceId: string) =>
  db
    .select()
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.sourceId, sourceId),
        inArray(ingestionJob.status, ["queued", "processing"]),
      ),
    );

const disconnectAuditsOf = (workspaceId: string) =>
  db
    .select({ id: auditEvent.id })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.action, "integration.salla_disconnected"),
      ),
    );

const chunkTextOf = async (sourceId: string) =>
  (
    await db
      .select({ content: documentChunk.content })
      .from(documentChunk)
      .where(eq(documentChunk.sourceId, sourceId))
  )
    .map((row) => row.content)
    .join("\n");

const postWebhook = (body: unknown, signature?: string) => {
  const raw = JSON.stringify(body);
  return appRouter.request(`${ORIGIN}/api/integrations/salla/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-salla-security-strategy": "Signature",
      "x-salla-signature":
        signature ??
        createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex"),
    },
    body: raw,
  });
};

const orderCreated = (merchant: string, id: number, mobile = 555555555) => ({
  event: "order.created",
  merchant: Number(merchant),
  created_at: new Date().toUTCString(),
  data: {
    id,
    reference_id: id + 1000,
    status: { name: "بإنتظار المراجعة", slug: "under_review" },
    amounts: { total: { amount: 230, currency: "SAR" } },
    customer: {
      first_name: "Sara",
      last_name: "Ali",
      mobile,
      mobile_code: "+966",
      email: "sara@example.com",
    },
    items: [{ name: "Rose box", quantity: 2 }],
  },
});

const cartAbandoned = (
  merchant: string,
  id: number,
  input: { event?: string; at: Date; total: number },
) => ({
  event: input.event ?? "abandoned.cart",
  merchant: Number(merchant),
  created_at: input.at.toISOString(),
  data: {
    id,
    total: { amount: input.total, currency: "SAR" },
    checkout_url: "https://ward.example/checkout/c1",
    customer: { name: "Omar", mobile: "+966501112222", email: null },
    items: [{ quantity: 1 }],
  },
});

const productEvent = (event: string, merchant: string) => ({
  event,
  merchant: Number(merchant),
  created_at: new Date().toISOString(),
  data: { id: 1, name: "Rose box" },
});

const resyncRequestsOf = (sourceId: string) =>
  db
    .select()
    .from(sallaResyncRequest)
    .where(eq(sallaResyncRequest.sourceId, sourceId));

/** Lets a delayed run start now. */
const startNow = (jobId: string) =>
  db
    .update(ingestionJob)
    .set({ nextAttemptAt: new Date(Date.now() - 1000) })
    .where(eq(ingestionJob.id, jobId));

const eventsOf = (workspaceId: string) =>
  db
    .select()
    .from(sallaStoreEvent)
    .where(eq(sallaStoreEvent.workspaceId, workspaceId));

const sallaSourcesOf = async (workspaceId: string) =>
  (
    await db
      .select()
      .from(dataSource)
      .where(eq(dataSource.workspaceId, workspaceId))
  ).filter((row) => row.metadata?.integration === "salla");

let ownerA: Actor;
let ownerB: Actor;
let wsA: { orgId: string; agentId: string };
let wsB: { orgId: string; agentId: string };
let sourceA = "";

beforeAll(async () => {
  ownerA = await signIn("owner-a");
  ownerB = await signIn("owner-b");
  wsA = await createWorkspace(ownerA, "a");
  wsB = await createWorkspace(ownerB, "b");
  // A can schedule re-syncs; B's plan re-syncs by hand only.
  premium.add(wsA.orgId);
  await seedConnection(wsB.orgId, MERCHANT_B, "access-b");
}, 60_000);

afterAll(async () => {
  if (orgIds.length) {
    await db
      .delete(trialRedemption)
      .where(inArray(trialRedemption.workspaceId, orgIds));
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) {
    await db.delete(user).where(inArray(user.id, userIds));
  }
});

const base = (orgId: string) =>
  `/api/organizations/${orgId}/integrations/salla`;

describe("Salla catalog sync", () => {
  it("refuses to sync a store that is not connected", async () => {
    const res = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "salla.not_connected" });

    const status = await call(ownerA, base(wsA.orgId));
    expect(await status.json()).toMatchObject({
      configured: true,
      connected: false,
      sources: [],
    });
  });

  it("syncs visible products and the store profile into the agent's knowledge", async () => {
    await seedConnection(wsA.orgId, MERCHANT_A, "access-a");
    salla.requests.length = 0;

    const first = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(first.status).toBe(202);
    const queued = (await first.json()) as { jobId: string; sourceId: string };
    sourceA = queued.sourceId;
    // A repeated click joins the queued run.
    const again = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(await again.json()).toMatchObject({ jobId: queued.jobId });
    // Nothing is read inside the request.
    expect(salla.requests).toEqual([]);

    const outcomes = await drainIngestionJobs(wsA.orgId);
    expect(outcomes).toMatchObject([{ sourceId: sourceA, status: "ready" }]);

    const [source] = await sallaSourcesOf(wsA.orgId);
    expect(source).toMatchObject({
      id: sourceA,
      agentId: wsA.agentId,
      type: "url",
      name: "https://ward.example",
      status: "ready",
      syncSchedule: "daily",
      metadata: expect.objectContaining({
        integration: "salla",
        productsCount: 2,
        pagesCount: 3,
      }),
    });
    expect(source?.lastSyncedAt).toBeInstanceOf(Date);
    expect(source?.totalChunks).toBeGreaterThan(0);

    const text = (
      await db
        .select({ content: documentChunk.content })
        .from(documentChunk)
        .where(eq(documentChunk.sourceId, sourceA))
    )
      .map((row) => row.content)
      .join("\n");
    expect(text).toContain("Rose box");
    expect(text).toContain("Price: 120 SAR");
    expect(text).toContain("Tulip vase");
    expect(text).toContain("same-day delivery");
    expect(text).not.toContain("Secret staff bouquet");

    // Only A's token, only Salla's API host.
    expect(salla.requests.length).toBeGreaterThan(0);
    for (const request of salla.requests) {
      expect(request.authorization).toBe("Bearer access-a");
      expect(new URL(request.url).host).toBe("api.salla.dev");
    }

    const status = (await (await call(ownerA, base(wsA.orgId))).json()) as {
      connected: boolean;
      sources: Record<string, unknown>[];
    };
    expect(status.connected).toBe(true);
    expect(status.sources).toEqual([
      expect.objectContaining({
        id: sourceA,
        agentId: wsA.agentId,
        agentName: "Agent a",
        status: "ready",
        productsCount: 2,
        isSyncing: false,
        syncSchedule: "daily",
      }),
    ]);
  });

  it("is read again on schedule and from the knowledge page's re-sync", async () => {
    const [source] = await sallaSourcesOf(wsA.orgId);
    expect(nextSyncAt(source!)).not.toBeNull();

    const tick = await enqueueDueSourceResyncs({
      workspaceId: wsA.orgId,
      now: new Date(Date.now() + DAY_MS + 60_000),
      isWorkspaceAllowed: async () => true,
    });
    expect(tick.enqueued).toBe(1);
    expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
      { sourceId: sourceA, status: "ready" },
    ]);

    const resync = await call(
      ownerA,
      `/api/organizations/${wsA.orgId}/agents/${wsA.agentId}/sources/${sourceA}/resync`,
      { body: {} },
    );
    expect(resync.status).toBe(202);
    expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
      { sourceId: sourceA, status: "ready" },
    ]);
  });

  it("refreshes a token Salla rejects mid-sync once, and finishes the read", async () => {
    salla.failNext = 1;
    salla.requests.length = 0;
    const res = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(res.status).toBe(202);
    expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
      { sourceId: sourceA, status: "ready" },
    ]);
    expect(
      salla.requests.filter((request) => request.url.endsWith("/oauth2/token")),
    ).toHaveLength(1);
    const status = await (await call(ownerA, base(wsA.orgId))).json();
    expect(status).toMatchObject({ connected: true });
  });

  it("fails as disconnected, without retries, when Salla refuses the refresh", async () => {
    const expiresAt = service.SALLA_TOKEN_EXPIRES_AT_SECRET;
    await setSecret(wsA.orgId, expiresAt, String(Date.now() - 1000));
    salla.rejectRefresh = true;
    try {
      const res = await call(ownerA, `${base(wsA.orgId)}/sync`, {
        body: { agentId: wsA.agentId },
      });
      const { jobId } = (await res.json()) as { jobId: string };
      await drainIngestionJobs(wsA.orgId);

      const [job] = await db
        .select()
        .from(ingestionJob)
        .where(eq(ingestionJob.id, jobId));
      expect(job).toMatchObject({ status: "failed", attempts: 1 });
      expect(publicFailureReason(job?.errorMessage)).toBe(
        "Salla store is not connected",
      );
    } finally {
      salla.rejectRefresh = false;
      await setSecret(wsA.orgId, expiresAt, String(Date.now() + 7 * DAY_MS));
    }
  });

  it("re-reads the store soon after Salla reports product changes, once per burst", async () => {
    const store = STORES["access-a"]!;
    const original = store.products;
    // The rose box was hidden in the store.
    store.products = original.map((product) =>
      typeof product === "object" &&
      product !== null &&
      "id" in product &&
      product.id === 1
        ? { ...product, status: "hidden" }
        : product,
    );
    try {
      for (const event of [
        "product.status.updated",
        "product.updated",
        "product.deleted",
      ]) {
        expect(
          (await postWebhook(productEvent(event, MERCHANT_A))).status,
        ).toBe(200);
      }
      // The webhooks only ask (one request for the burst); never a job.
      expect(await resyncRequestsOf(sourceA)).toHaveLength(1);
      expect(await activeJobsOf(sourceA)).toEqual([]);

      // The scheduler tick queues one run, a little later.
      expect(
        await drainSallaResyncRequests({ workspaceId: wsA.orgId }),
      ).toEqual({ queued: 1, dropped: 0 });
      const active = await activeJobsOf(sourceA);
      expect(active).toHaveLength(1);
      expect(active[0]!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
      expect(await resyncRequestsOf(sourceA)).toEqual([]);
      expect(await drainIngestionJobs(wsA.orgId)).toEqual([]);

      await startNow(active[0]!.id);
      expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
        { sourceId: sourceA, status: "ready" },
      ]);
      const text = await chunkTextOf(sourceA);
      expect(text).not.toContain("Rose box");
      expect(text).toContain("Tulip vase");

      // Another store's product changes ask nothing here.
      expect(
        (await postWebhook(productEvent("product.updated", MERCHANT_B))).status,
      ).toBe(200);
      expect(await resyncRequestsOf(sourceA)).toEqual([]);
      expect(await activeJobsOf(sourceA)).toEqual([]);
    } finally {
      store.products = original;
    }
  });

  it("reads a product change made during a running sync in a follow-up run", async () => {
    const store = STORES["access-a"]!;
    const original = store.products;
    // While the sync reads the products, the tulip vase is hidden and Salla
    // says so: that run already has the old page.
    salla.onProductsRead = async () => {
      salla.onProductsRead = undefined;
      store.products = original.map((product) =>
        typeof product === "object" &&
        product !== null &&
        "id" in product &&
        product.id === 2
          ? { ...product, status: "hidden" }
          : product,
      );
      const res = await postWebhook(
        productEvent("product.status.updated", MERCHANT_A),
      );
      expect(res.status).toBe(200);
    };
    try {
      const res = await call(ownerA, `${base(wsA.orgId)}/sync`, {
        body: { agentId: wsA.agentId },
      });
      expect(res.status).toBe(202);
      expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
        { sourceId: sourceA, status: "ready" },
      ]);
      expect(await chunkTextOf(sourceA)).toContain("Tulip vase");

      // A follow-up run is queued once that run ended, a little later.
      const [followUp] = await activeJobsOf(sourceA);
      expect(followUp).toMatchObject({ status: "queued" });
      expect(followUp!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
      expect(await resyncRequestsOf(sourceA)).toEqual([]);
      await startNow(followUp!.id);
      expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
        { sourceId: sourceA, status: "ready" },
      ]);
      const text = await chunkTextOf(sourceA);
      expect(text).not.toContain("Tulip vase");
      expect(text).toContain("Rose box");
      expect(await activeJobsOf(sourceA)).toEqual([]);
    } finally {
      salla.onProductsRead = undefined;
      store.products = original;
    }
  });

  it("answers a burst of product webhooks at once while a run holds its rows", async () => {
    const res = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(res.status).toBe(202);
    const [job] = await activeJobsOf(sourceA);
    // A worker runs it, and its result transaction keeps the job and source
    // rows locked while the chunks are rewritten.
    const claimed = {
      status: "processing" as const,
      attempts: 1,
      startedAt: new Date(),
      heartbeatAt: new Date(),
    };
    await db
      .update(ingestionJob)
      .set(claimed)
      .where(eq(ingestionJob.id, job!.id));
    const locked = gate();
    const release = gate();
    const result = db.transaction(async (tx) => {
      await tx
        .update(ingestionJob)
        .set({ heartbeatAt: new Date() })
        .where(eq(ingestionJob.id, job!.id));
      await tx
        .update(dataSource)
        .set({ updatedAt: new Date() })
        .where(eq(dataSource.id, sourceA));
      locked.open();
      await release.opened;
    });
    await locked.opened;
    try {
      // More deliveries at once than the pool has connections.
      const burst = Array.from({ length: 25 }, async () =>
        postWebhook(productEvent("product.updated", MERCHANT_A)),
      );
      const answered = await Promise.race([
        Promise.all(burst),
        sleep(5000, null),
      ]);
      expect(answered).not.toBeNull();
      for (const delivery of answered ?? []) {
        expect(delivery.status).toBe(200);
      }
      expect(await resyncRequestsOf(sourceA)).toHaveLength(1);
    } finally {
      release.open();
      await result;
    }

    // That worker died; the run is handed back and read again, after the
    // changes: it covers them.
    await db
      .update(ingestionJob)
      .set({
        status: "queued",
        attempts: 0,
        startedAt: null,
        heartbeatAt: null,
      })
      .where(eq(ingestionJob.id, job!.id));
    expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
      { sourceId: sourceA, status: "ready" },
    ]);
    expect(await resyncRequestsOf(sourceA)).toEqual([]);
    expect(await activeJobsOf(sourceA)).toEqual([]);
  }, 30_000);

  it("drops a request that a later read of the store covers", async () => {
    expect(
      (await postWebhook(productEvent("product.updated", MERCHANT_A))).status,
    ).toBe(200);
    expect(await resyncRequestsOf(sourceA)).toHaveLength(1);
    // A sync started after the change reads it.
    const res = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(res.status).toBe(202);
    expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
      { sourceId: sourceA, status: "ready" },
    ]);
    expect(await resyncRequestsOf(sourceA)).toEqual([]);
    expect(await drainSallaResyncRequests({ workspaceId: wsA.orgId })).toEqual({
      queued: 0,
      dropped: 0,
    });
    expect(await activeJobsOf(sourceA)).toEqual([]);
  });

  it("keeps a request through a crash, for the scheduler tick", async () => {
    // A run ended and the worker died before it looked at the requests:
    // the request is still there, with no run.
    await db.insert(sallaResyncRequest).values({
      sourceId: sourceA,
      workspaceId: wsA.orgId,
      requestedAt: new Date(Date.now() - 10 * 60 * 1000),
    });
    expect(await activeJobsOf(sourceA)).toEqual([]);

    expect(await drainSallaResyncRequests({ workspaceId: wsA.orgId })).toEqual({
      queued: 1,
      dropped: 0,
    });
    // Asked long enough ago: the run starts at once.
    const [job] = await activeJobsOf(sourceA);
    expect(job).toMatchObject({ status: "queued", nextAttemptAt: null });
    expect(await resyncRequestsOf(sourceA)).toEqual([]);
    expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
      { sourceId: sourceA, status: "ready" },
    ]);
  });

  it("leaves a request alone while its source has a run", async () => {
    const res = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(res.status).toBe(202);
    await db.insert(sallaResyncRequest).values({
      sourceId: sourceA,
      workspaceId: wsA.orgId,
    });
    expect(await drainSallaResyncRequests({ workspaceId: wsA.orgId })).toEqual({
      queued: 0,
      dropped: 0,
    });
    expect(await resyncRequestsOf(sourceA)).toHaveLength(1);
    expect(await activeJobsOf(sourceA)).toHaveLength(1);
    // That run reads the store after the request: it covers it.
    expect(await drainIngestionJobs(wsA.orgId)).toMatchObject([
      { sourceId: sourceA, status: "ready" },
    ]);
    expect(await resyncRequestsOf(sourceA)).toEqual([]);
    expect(await activeJobsOf(sourceA)).toEqual([]);
  });

  it("queues no run over the plan, spend or storage limit", async () => {
    await db.insert(sallaResyncRequest).values({
      sourceId: sourceA,
      workspaceId: wsA.orgId,
    });
    const asked: string[] = [];
    expect(
      await drainSallaResyncRequests({
        workspaceId: wsA.orgId,
        isWorkspaceAllowed: async (workspaceId) => {
          asked.push(workspaceId);
          return false;
        },
      }),
    ).toEqual({ queued: 0, dropped: 1 });
    expect(asked).toEqual([wsA.orgId]);
    expect(await activeJobsOf(sourceA)).toEqual([]);
    // Dropped, as the webhook drops a change over the limit.
    expect(await resyncRequestsOf(sourceA)).toEqual([]);
  });

  it("fails without retries when Salla no longer accepts the token", async () => {
    salla.failWith = 401;
    try {
      const res = await call(ownerA, `${base(wsA.orgId)}/sync`, {
        body: { agentId: wsA.agentId },
      });
      const { jobId } = (await res.json()) as { jobId: string };
      await drainIngestionJobs(wsA.orgId);

      const [job] = await db
        .select()
        .from(ingestionJob)
        .where(eq(ingestionJob.id, jobId));
      expect(job).toMatchObject({ status: "failed", attempts: 1 });
      expect(publicFailureReason(job?.errorMessage)).toBe(
        "Salla store is not connected",
      );
      // The agent keeps answering from the last good reading.
      const [source] = await sallaSourcesOf(wsA.orgId);
      expect(source).toMatchObject({ status: "ready" });
    } finally {
      salla.failWith = 0;
    }
  });

  it("never syncs into another workspace's agent, nor lets B read or sync A's store", async () => {
    const intoB = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsB.agentId },
    });
    expect(intoB.status).toBe(404);
    expect(await sallaSourcesOf(wsB.orgId)).toEqual([]);

    expect((await call(ownerB, base(wsA.orgId))).status).toBe(403);
    expect((await call(ownerB, `${base(wsA.orgId)}/events`)).status).toBe(403);
    expect(
      (
        await call(ownerB, `${base(wsA.orgId)}/sync`, {
          body: { agentId: wsA.agentId },
        })
      ).status,
    ).toBe(403);

    // B syncs its own store with its own token.
    salla.requests.length = 0;
    const own = await call(ownerB, `${base(wsB.orgId)}/sync`, {
      body: { agentId: wsB.agentId },
    });
    expect(own.status).toBe(202);
    await drainIngestionJobs(wsB.orgId);
    for (const request of salla.requests) {
      expect(request.authorization).toBe("Bearer access-b");
    }
    const [sourceB] = await sallaSourcesOf(wsB.orgId);
    // B's plan has no scheduled re-sync, so its store is re-read by hand.
    expect(sourceB).toMatchObject({ status: "ready", syncSchedule: "manual" });
  });
});

describe("Salla store webhooks", () => {
  it("rejects a delivery with a bad signature and stores nothing", async () => {
    const res = await postWebhook(
      orderCreated(MERCHANT_A, 501),
      "0".repeat(64),
    );
    expect(res.status).toBe(401);
    expect(await eventsOf(wsA.orgId)).toEqual([]);
  });

  it("stores a new order once for the store's workspace only", async () => {
    const delivery = orderCreated(MERCHANT_A, 501);
    expect((await postWebhook(delivery)).status).toBe(200);
    // Salla retries the same delivery.
    expect((await postWebhook(delivery)).status).toBe(200);

    const rows = await eventsOf(wsA.orgId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "order_created",
      merchantId: MERCHANT_A,
      resourceId: "501",
      reference: "1501",
      status: "under_review",
      total: 230,
      currency: "SAR",
      itemCount: 2,
      customerName: "Sara Ali",
      customerPhone: "966555555555",
      customerEmail: "sara@example.com",
    });
    expect(await eventsOf(wsB.orgId)).toEqual([]);
  });

  it("keeps one row per abandoned cart, updated only by newer deliveries", async () => {
    const at = new Date(Date.now() - 60_000);
    await postWebhook(cartAbandoned(MERCHANT_A, 77, { at, total: 100 }));
    await postWebhook(
      cartAbandoned(MERCHANT_A, 77, {
        event: "abandoned.cart.update",
        at: new Date(at.getTime() + 30_000),
        total: 150,
      }),
    );
    // A late retry of the first delivery does not undo the update.
    await postWebhook(cartAbandoned(MERCHANT_A, 77, { at, total: 100 }));

    const carts = (await eventsOf(wsA.orgId)).filter(
      (row) => row.type === "cart_abandoned",
    );
    expect(carts).toHaveLength(1);
    expect(carts[0]).toMatchObject({
      resourceId: "77",
      total: 150,
      checkoutUrl: "https://ward.example/checkout/c1",
      customerPhone: "966501112222",
    });
  });

  it("ignores events of a store no workspace has connected", async () => {
    const res = await postWebhook(orderCreated("123", 999));
    expect(res.status).toBe(200);
    const stray = await db
      .select()
      .from(sallaStoreEvent)
      .where(eq(sallaStoreEvent.merchantId, "123"));
    expect(stray).toEqual([]);
  });

  it("answers a failed write with a bare error, never the customer's details", async () => {
    const logged = vi.spyOn(logger, "error");
    const failure = Object.assign(
      new Error(
        'Failed query: insert into "salla_store_event" params: Sara Ali,966555555555,sara@example.com',
      ),
      {
        name: "DrizzleQueryError",
        cause: Object.assign(new Error("deadlock detected"), {
          code: "40P01",
        }),
      },
    );
    const transaction = vi
      .spyOn(db, "transaction")
      .mockRejectedValueOnce(failure);
    try {
      const res = await postWebhook(orderCreated(MERCHANT_A, 503));
      expect(res.status).toBe(500);
      const body = await res.text();
      expect(JSON.parse(body)).toMatchObject({ code: "salla.webhook_failed" });
      expect(logged).toHaveBeenCalledWith(
        { errorName: "DrizzleQueryError", code: "40P01" },
        "Salla webhook failed",
      );
      const seen = `${body}${JSON.stringify(logged.mock.calls)}`;
      expect(seen).not.toMatch(/966555555555|Sara|sara@example/);
    } finally {
      transaction.mockRestore();
      logged.mockRestore();
    }
    expect(
      (await eventsOf(wsA.orgId)).filter((row) => row.resourceId === "503"),
    ).toEqual([]);
  });

  it("stores nothing for an order that arrives while the store is removed", async () => {
    const merchant = `2${Date.now()}`;
    const ws = await createWorkspace(ownerA, "r");
    await seedConnection(ws.orgId, merchant, "access-a");
    const removed = gate();
    const release = gate();
    const removal = db.transaction(async (tx) => {
      await removeSallaConnection(tx, ws.orgId);
      removed.open();
      await release.opened;
    });
    await removed.opened;
    const delivery = postWebhook(orderCreated(merchant, 921));
    await sleep(300);
    release.open();
    await removal;

    expect((await delivery).status).toBe(200);
    expect(await eventsOf(ws.orgId)).toEqual([]);
  });

  it("stores a total rounded to cents from the amount as Salla sent it", async () => {
    const merchant = `22${Date.now()}`;
    const ws = await createWorkspace(ownerA, "tt");
    await seedConnection(ws.orgId, merchant, "access-a");
    const at = new Date();
    for (const [id, total] of [
      [41, 1.005],
      [42, 0.145],
    ] as const) {
      expect(
        (await postWebhook(cartAbandoned(merchant, id, { at, total }))).status,
      ).toBe(200);
    }
    const totals = Object.fromEntries(
      (await eventsOf(ws.orgId)).map((row) => [row.resourceId, row.total]),
    );
    expect(totals).toEqual({ "41": 1.01, "42": 0.15 });
  });

  it("keeps an order that arrives while its workspace reconnects the store", async () => {
    const merchant = `21${Date.now()}`;
    const ws = await createWorkspace(ownerA, "rc");
    await seedConnection(ws.orgId, merchant, "access-a");
    // A reconnect replaces the marker row in its transaction.
    const replaced = gate();
    const release = gate();
    const reconnect = db.transaction(async (tx) => {
      const name = service.sallaMerchantMarker(merchant);
      await tx
        .delete(workspaceSecret)
        .where(
          and(
            eq(workspaceSecret.workspaceId, ws.orgId),
            eq(workspaceSecret.name, name),
          ),
        );
      await tx.insert(workspaceSecret).values({
        workspaceId: ws.orgId,
        name,
        encryptedValue: encryptWorkspaceSecret(ws.orgId, name, merchant),
      });
      replaced.open();
      await release.opened;
    });
    await replaced.opened;
    const delivery = postWebhook(orderCreated(merchant, 922));
    await sleep(300);
    release.open();
    await reconnect;

    expect((await delivery).status).toBe(200);
    expect((await eventsOf(ws.orgId)).map((row) => row.resourceId)).toEqual([
      "922",
    ]);
  });

  it("lists each workspace's own events only", async () => {
    await postWebhook(orderCreated(MERCHANT_B, 601, 511111111));

    const listA = (await (
      await call(ownerA, `${base(wsA.orgId)}/events`)
    ).json()) as { events: { resourceId: string }[] };
    const listB = (await (
      await call(ownerB, `${base(wsB.orgId)}/events`)
    ).json()) as { events: { resourceId: string }[] };
    expect(listA.events.map((e) => e.resourceId).sort()).toEqual(["501", "77"]);
    expect(listB.events.map((e) => e.resourceId)).toEqual(["601"]);

    const carts = (await (
      await call(ownerA, `${base(wsA.orgId)}/events?type=cart_abandoned`)
    ).json()) as { events: { resourceId: string }[] };
    expect(carts.events.map((e) => e.resourceId)).toEqual(["77"]);
  });
});

describe("Salla uninstall and disconnect", () => {
  it("app.uninstalled removes the tokens, the synced catalog and the stored events", async () => {
    const res = await postWebhook({
      event: "app.uninstalled",
      merchant: Number(MERCHANT_A),
      created_at: new Date().toISOString(),
    });
    expect(res.status).toBe(200);

    const secrets = await db
      .select({ name: workspaceSecret.name })
      .from(workspaceSecret)
      .where(eq(workspaceSecret.workspaceId, wsA.orgId));
    expect(secrets).toEqual([]);
    expect(await sallaSourcesOf(wsA.orgId)).toEqual([]);
    expect(
      await db
        .select({ id: documentChunk.id })
        .from(documentChunk)
        .where(eq(documentChunk.sourceId, sourceA)),
    ).toEqual([]);
    expect(await eventsOf(wsA.orgId)).toEqual([]);

    const [entry] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, wsA.orgId),
          eq(auditEvent.action, "integration.salla_uninstalled"),
        ),
      )
      .orderBy(desc(auditEvent.createdAt));
    expect(entry?.diff).toMatchObject({ sources: 1, events: 2 });

    // B's store is untouched.
    expect(await sallaSourcesOf(wsB.orgId)).toHaveLength(1);
    expect(await eventsOf(wsB.orgId)).toHaveLength(1);
  });

  it("disconnect removes the workspace's synced catalog and events too", async () => {
    const res = await call(ownerB, base(wsB.orgId), { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(await sallaSourcesOf(wsB.orgId)).toEqual([]);
    expect(await eventsOf(wsB.orgId)).toEqual([]);
    const status = await (await call(ownerB, base(wsB.orgId))).json();
    expect(status).toMatchObject({ connected: false, sources: [] });
  });

  it("disconnect waits for a running sync's write instead of deadlocking with it", async () => {
    const ws = await createWorkspace(ownerA, "d");
    await seedConnection(ws.orgId, `1${Date.now()}`, "access-a");
    const queued = (await (
      await call(ownerA, `${base(ws.orgId)}/sync`, {
        body: { agentId: ws.agentId },
      })
    ).json()) as { jobId: string; sourceId: string };

    // A worker's result transaction: the job row first, then the source.
    const locked = gate();
    const proceed = gate();
    const worker = db.transaction(async (tx) => {
      await tx
        .select({ id: ingestionJob.id })
        .from(ingestionJob)
        .where(eq(ingestionJob.id, queued.jobId))
        .for("update");
      locked.open();
      await proceed.opened;
      await tx
        .update(dataSource)
        .set({ status: "indexing" })
        .where(eq(dataSource.id, queued.sourceId));
    });
    await locked.opened;
    const disconnect = call(ownerA, base(ws.orgId), { method: "DELETE" });
    await sleep(300);
    proceed.open();

    await expect(worker).resolves.toBeUndefined();
    expect((await disconnect).status).toBe(200);
    expect(await sallaSourcesOf(ws.orgId)).toEqual([]);
    expect(await secretNamesOf(ws.orgId)).toEqual([]);
  });
});

const trialOf = async (workspaceId: string) =>
  (
    await db
      .select({ trialEndsAt: organization.trialEndsAt })
      .from(organization)
      .where(eq(organization.id, workspaceId))
  )[0]?.trialEndsAt;

describe("reconnecting Salla", () => {
  const connect = (owner: Actor, workspaceId: string) =>
    call(
      owner,
      `/api/integrations/salla/callback?code=code-${RUN_ID}&state=${encodeURIComponent(
        service.createSallaState(
          { workspaceId, userId: owner.id },
          "salla-client-secret-for-tests",
        ),
      )}`,
    );

  it("keeps the store's data on a reconnect, and drops it for another store", async () => {
    const ws = await createWorkspace(ownerA, "c");
    premium.add(ws.orgId);
    const oldMerchant = `6${Date.now()}`;
    const newMerchant = `5${Date.now()}`;
    await seedConnection(ws.orgId, oldMerchant, "access-a");
    const sync = await call(ownerA, `${base(ws.orgId)}/sync`, {
      body: { agentId: ws.agentId },
    });
    expect(sync.status).toBe(202);
    await drainIngestionJobs(ws.orgId);
    expect((await postWebhook(orderCreated(oldMerchant, 901))).status).toBe(
      200,
    );
    expect(await sallaSourcesOf(ws.orgId)).toHaveLength(1);
    expect(await eventsOf(ws.orgId)).toHaveLength(1);

    // The same store again (e.g. after a token problem): nothing is lost.
    salla.install = { accessToken: "access-a", merchantId: oldMerchant };
    const again = await connect(ownerA, ws.orgId);
    expect(again.status).toBe(302);
    expect(await sallaSourcesOf(ws.orgId)).toHaveLength(1);
    expect(await eventsOf(ws.orgId)).toHaveLength(1);

    // Another store: the old one's products and customers go with it.
    salla.install = { accessToken: "access-b", merchantId: newMerchant };
    const other = await connect(ownerA, ws.orgId);
    expect(other.status).toBe(302);
    expect(other.headers.get("location")).toBe(
      `http://localhost:3000/dashboard/salla-sync-c-${RUN_ID}/settings/integrations?salla=connected`,
    );
    expect(await sallaSourcesOf(ws.orgId)).toEqual([]);
    expect(await eventsOf(ws.orgId)).toEqual([]);
    const names = (
      await db
        .select({ name: workspaceSecret.name })
        .from(workspaceSecret)
        .where(eq(workspaceSecret.workspaceId, ws.orgId))
    ).map((row) => row.name);
    expect(names).toContain(service.sallaMerchantMarker(newMerchant));
    expect(names).not.toContain(service.sallaMerchantMarker(oldMerchant));
    const [audit] = await db
      .select({ diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, ws.orgId),
          eq(auditEvent.action, "integration.salla_connected"),
          eq(auditEvent.resourceId, newMerchant),
        ),
      );
    expect(audit?.diff).toEqual({
      merchantId: newMerchant,
      replaced: { sources: 1, events: 1 },
    });
  });

  it("moves a store to the workspace that connects it last, and clears the other", async () => {
    const merchant = `4${Date.now()}`;
    const from = await createWorkspace(ownerA, "x");
    const to = await createWorkspace(ownerB, "y");
    await seedConnection(from.orgId, merchant, "access-a");
    const sync = await call(ownerA, `${base(from.orgId)}/sync`, {
      body: { agentId: from.agentId },
    });
    expect(sync.status).toBe(202);
    await drainIngestionJobs(from.orgId);
    expect((await postWebhook(orderCreated(merchant, 911))).status).toBe(200);
    expect(await eventsOf(from.orgId)).toHaveLength(1);

    salla.install = { accessToken: "access-a", merchantId: merchant };
    expect((await connect(ownerB, to.orgId)).status).toBe(302);

    // The store's tokens, catalog and customers left the old workspace.
    expect(await secretNamesOf(from.orgId)).toEqual([]);
    expect(await sallaSourcesOf(from.orgId)).toEqual([]);
    expect(await eventsOf(from.orgId)).toEqual([]);
    const [moved] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, from.orgId),
          eq(auditEvent.action, "integration.salla_disconnected"),
        ),
      );
    expect(moved).toMatchObject({
      actorType: "system",
      actorId: null,
      diff: { reason: "connected_elsewhere", sources: 1, events: 1 },
    });
    // Nothing about the workspace it moved to, nor who moved it.
    expect(JSON.stringify(moved)).not.toContain(to.orgId);
    expect(JSON.stringify(moved)).not.toContain(ownerB.id);

    // Webhooks reach the new workspace only.
    expect((await postWebhook(orderCreated(merchant, 912))).status).toBe(200);
    expect(await eventsOf(from.orgId)).toEqual([]);
    expect((await eventsOf(to.orgId)).map((row) => row.resourceId)).toEqual([
      "912",
    ]);

    // The database itself refuses one store in two workspaces.
    const name = service.sallaMerchantMarker(merchant);
    const refused = await db
      .insert(workspaceSecret)
      .values({
        workspaceId: from.orgId,
        name,
        encryptedValue: encryptWorkspaceSecret(from.orgId, name, merchant),
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(refused).toMatchObject({ cause: { code: "23505" } });
  });

  it("leaves a workspace that moved to another store meanwhile when its old store is taken", async () => {
    const oldStore = `31${Date.now()}`;
    const newStore = `32${Date.now()}`;
    const mover = await createWorkspace(ownerA, "mv");
    const taker = await createWorkspace(ownerB, "tk");
    await seedConnection(mover.orgId, oldStore, "access-a");

    const move = await holdStoreMove(mover.orgId, oldStore, newStore);
    salla.install = { accessToken: "access-b", merchantId: oldStore };
    const connecting = connect(ownerB, taker.orgId);
    await sleep(300);
    move.release();
    await move.done;
    expect((await connecting).status).toBe(302);

    // The mover keeps its new store; only the taker holds the old one.
    const names = await secretNamesOf(mover.orgId);
    expect(names).toContain(service.sallaMerchantMarker(newStore));
    expect(names).toContain(service.SALLA_ACCESS_TOKEN_SECRET);
    expect(await disconnectAuditsOf(mover.orgId)).toEqual([]);
    expect(await secretNamesOf(taker.orgId)).toContain(
      service.sallaMerchantMarker(oldStore),
    );
  });

  it("leaves a workspace that moved to another store meanwhile when its old store is uninstalled", async () => {
    const oldStore = `33${Date.now()}`;
    const newStore = `34${Date.now()}`;
    const mover = await createWorkspace(ownerA, "mu");
    await seedConnection(mover.orgId, oldStore, "access-a");

    const move = await holdStoreMove(mover.orgId, oldStore, newStore);
    const uninstall = postWebhook({
      event: "app.uninstalled",
      merchant: Number(oldStore),
      created_at: new Date().toISOString(),
    });
    await sleep(300);
    move.release();
    await move.done;
    expect((await uninstall).status).toBe(200);

    const names = await secretNamesOf(mover.orgId);
    expect(names).toContain(service.sallaMerchantMarker(newStore));
    expect(names).toContain(service.SALLA_ACCESS_TOKEN_SECRET);
  });

  it("ends a new email's trial when its store already had one (#669)", async () => {
    const merchant = `7${Date.now()}`;
    const trialEndsAt = new Date(Date.now() + 7 * 24 * 3600 * 1000);
    const trialWorkspace = async (owner: Actor, label: string) => {
      const ws = await createWorkspace(owner, label);
      await db
        .update(organization)
        .set({ trialEndsAt })
        .where(eq(organization.id, ws.orgId));
      return ws;
    };
    const firstOwner = await signIn("trial-1");
    const newEmail = await signIn("trial-2");
    const first = await trialWorkspace(firstOwner, "t1");
    const second = await trialWorkspace(newEmail, "t2");

    salla.install = { accessToken: "access-a", merchantId: merchant };
    expect((await connect(firstOwner, first.orgId)).status).toBe(302);
    // A reconnect of the store that redeemed it keeps the trial.
    expect((await connect(firstOwner, first.orgId)).status).toBe(302);
    expect(await trialOf(first.orgId)).toEqual(trialEndsAt);

    const before = Date.now();
    expect((await connect(newEmail, second.orgId)).status).toBe(302);
    const ended = await trialOf(second.orgId);
    expect(ended!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(ended!.getTime()).toBeLessThanOrEqual(Date.now());
    const [audit] = await db
      .select({ diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, second.orgId),
          eq(auditEvent.action, "integration.salla_connected"),
        ),
      );
    expect(audit?.diff).toEqual({ merchantId: merchant, trialEnded: true });
  });

  /** Which workspace holds each store, by its marker. */
  const storeOwners = async (merchants: string[]) =>
    new Map(
      (
        await db
          .select({
            name: workspaceSecret.name,
            workspaceId: workspaceSecret.workspaceId,
          })
          .from(workspaceSecret)
          .where(
            inArray(
              workspaceSecret.name,
              merchants.map((m) => service.sallaMerchantMarker(m)),
            ),
          )
      ).map((row) => [row.name, row.workspaceId]),
    );

  it("lets two workspaces take over each other's stores at once", async () => {
    const storeX = `35${Date.now()}`;
    const storeY = `36${Date.now()}`;
    const x = await createWorkspace(ownerA, "sx");
    const y = await createWorkspace(ownerB, "sy");
    await seedConnection(x.orgId, storeX, "access-a");
    await seedConnection(y.orgId, storeY, "access-b");

    // A sanity check, not a regression test for #692 (it passes without
    // the fix): the sorted token locks already run the two swaps one at a
    // time, so only the first reaches its audit event while the hold is
    // on; the second waits behind it on a token lock (waitFor counts it).
    // The cross-provider test below is the one that proves the fix.
    const hold = await holdAuditChains([x.orgId, y.orgId]);
    try {
      salla.install = { accessToken: "access-b", merchantId: storeY };
      const xTakesY = connect(ownerA, x.orgId);
      await hold.waitFor(1);
      salla.install = { accessToken: "access-a", merchantId: storeX };
      const yTakesX = connect(ownerB, y.orgId);
      await hold.waitFor(2);
      hold.release();
      await hold.done;
      const results = await Promise.all([xTakesY, yTakesX]);
      expect(results.map((res) => res.status)).toEqual([302, 302]);
    } finally {
      hold.release();
      await hold.done.catch(() => undefined);
    }

    expect(await storeOwners([storeX, storeY])).toEqual(
      new Map([
        [service.sallaMerchantMarker(storeX), y.orgId],
        [service.sallaMerchantMarker(storeY), x.orgId],
      ]),
    );
  });

  it("takes a store while the other workspace takes a Shopify shop back (#692)", async () => {
    const store = `37${Date.now()}`;
    const shop = `salla-cross-${RUN_ID}.myshopify.com`;
    const w1 = await createWorkspace(ownerA, "c1");
    const w2 = await createWorkspace(ownerB, "c2");
    await seedConnection(w2.orgId, store, "access-a");
    await connectShopifyShop({
      workspaceId: w1.orgId,
      userId: ownerA.id,
      shop,
      accessToken: `shpat_${RUN_ID}`,
      authorizedAt: new Date(),
    });

    // W1 takes W2's store while W2 takes W1's shop: each disconnects the
    // other workspace first, then audits its own connect.
    const hold = await holdAuditChains([w1.orgId, w2.orgId]);
    try {
      salla.install = { accessToken: "access-a", merchantId: store };
      const sallaMove = connect(ownerA, w1.orgId);
      await hold.waitFor(1);
      const shopifyMove = connectShopifyShop({
        workspaceId: w2.orgId,
        userId: ownerB.id,
        shop,
        accessToken: `shpat_${RUN_ID}_2`,
        authorizedAt: new Date(),
      });
      await hold.waitFor(2);
      hold.release();
      await hold.done;
      const results = await Promise.allSettled([sallaMove, shopifyMove]);
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
      ]);
      expect(
        results[0]?.status === "fulfilled" ? results[0].value.status : null,
      ).toBe(302);
    } finally {
      hold.release();
      await hold.done.catch(() => undefined);
    }

    expect(await storeOwners([store])).toEqual(
      new Map([[service.sallaMerchantMarker(store), w1.orgId]]),
    );
    const [shopOwner] = await db
      .select({ workspaceId: shopifyConnection.workspaceId })
      .from(shopifyConnection)
      .where(eq(shopifyConnection.shop, shop));
    expect(shopOwner?.workspaceId).toBe(w2.orgId);
  });
});
