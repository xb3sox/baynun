import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  dataSource,
  documentChunk,
  organization,
  sallaResyncRequest,
  shopifyConnection,
  trialRedemption,
  user,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { holdAuditChains } from "./audit-chain-hold";

import type { SafeHttpDeps } from "../modules/core/safe-http";

/**
 * Zid app (#100) against the real database and the real worker code: OAuth
 * install, catalog sync into knowledge, product webhooks, order lookup,
 * uninstall and disconnect, one workspace per store. Zid is a fake server
 * behind the safe HTTP client (never the network): each manager token
 * sees its own store, and every request is recorded.
 */
const { WEBHOOK_SECRET, zid } = vi.hoisted(() => {
  process.env.ZID_CLIENT_ID = "zid-client-test";
  process.env.ZID_CLIENT_SECRET = "zid-client-secret-for-tests";
  process.env.ZID_WEBHOOK_SECRET = "zid-webhook-secret-for-tests";
  return {
    WEBHOOK_SECRET: "zid-webhook-secret-for-tests",
    zid: {
      requests: [] as {
        url: string;
        method: string;
        headers: Record<string, string>;
        body?: string;
      }[],
      /** What the next OAuth install connects: its manager token. */
      install: "",
      /** Manager tokens Zid revoked (the app was uninstalled). */
      revoked: new Set<string>(),
      /** Zid answers 503 to every API call (an outage). */
      down: false,
      /** Runs when a revoked token reads the profile (before it answers). */
      onRevokedProfile: null as (() => Promise<void>) | null,
    },
  };
});

interface FakeStore {
  id: number;
  profile: Record<string, unknown>;
  products: Record<string, unknown>[];
  orders: Record<string, unknown>[];
}

/** A store no earlier run connected, so no trial redeemed it yet (#669). */
const TRIAL_STORE_ID = 100_000_000 + Math.floor(Math.random() * 800_000_000);

const STORES: Record<string, FakeStore> = {
  "manager-t": {
    id: TRIAL_STORE_ID,
    profile: {
      id: TRIAL_STORE_ID,
      title: "Trial",
      url: "https://t.zid.store/",
    },
    products: [],
    orders: [],
  },
  "manager-a": {
    id: 3001,
    profile: { id: 3001, title: "Ward", url: "https://ward.zid.store/" },
    products: [
      {
        id: "p-1",
        name: { ar: "بوكس ورد", en: "Rose box" },
        price: 120,
        currency: "SAR",
        quantity: 5,
        is_draft: false,
        html_url: "https://ward.zid.store/products/rose-box",
        description: { en: "<p>Twelve red roses in a gift box.</p>" },
      },
      {
        id: "p-2",
        name: { en: "Secret staff bouquet" },
        price: 10,
        is_draft: true,
      },
    ],
    orders: [
      {
        id: 60407024,
        order_status: { name: "Delivered", code: "delivered" },
        customer: { mobile: "966557777777" },
        order_total: "230.00",
        currency_code: "SAR",
      },
    ],
  },
  "manager-b": {
    id: 3002,
    profile: { id: 3002, title: "Oud", url: "https://oud.zid.store/" },
    products: [{ id: "p-9", name: { en: "Cambodi oud oil" }, price: 450 }],
    orders: [],
  },
};

vi.mock("../modules/core/safe-http", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/core/safe-http")>();
  return {
    ...actual,
    safeHttpRequest: async (
      input: {
        url: string;
        method: string;
        headers?: Record<string, string>;
        body?: string;
      },
      _deps?: SafeHttpDeps,
    ) => {
      const url = new URL(input.url);
      const headers = input.headers ?? {};
      zid.requests.push({
        url: input.url,
        method: input.method,
        headers,
        body: input.body,
      });
      const answer = (status: number, body: unknown) => ({
        url: input.url,
        status,
        headers: { "content-type": "application/json" },
        bodyBuffer: Buffer.from(JSON.stringify(body)),
        pinnedAddress: "104.18.20.10",
      });
      if (url.host === "oauth.zid.sa" && url.pathname === "/oauth/token") {
        const form = new URLSearchParams(input.body ?? "");
        const manager =
          form.get("grant_type") === "refresh_token"
            ? (form.get("refresh_token") ?? "").replace(/^refresh-/, "")
            : zid.install;
        return answer(200, {
          token_type: "Bearer",
          expires_in: 94_608_000,
          authorization: `auth-${manager}`,
          access_token: manager,
          refresh_token: `refresh-${manager}`,
        });
      }
      if (url.host !== "api.zid.sa") return answer(404, {});
      if (zid.down) return answer(503, {});
      const manager = headers["x-manager-token"] ?? "";
      if (
        zid.revoked.has(manager) &&
        url.pathname === "/v1/managers/account/profile"
      ) {
        await zid.onRevokedProfile?.();
      }
      const store = STORES[manager];
      if (
        !store ||
        zid.revoked.has(manager) ||
        headers.authorization !== `Bearer auth-${manager}`
      ) {
        return answer(401, { message: { code: "ERROR_SESSION_INVALID" } });
      }
      if (url.pathname === "/v1/managers/account/profile") {
        return answer(200, { user: { store: store.profile } });
      }
      if (url.pathname === "/v1/managers/webhooks") {
        return answer(200, { status: "object" });
      }
      if (url.pathname === "/v1/products/") {
        if (headers["store-id"] !== String(store.id)) return answer(403, {});
        return answer(200, { next: null, results: store.products });
      }
      if (url.pathname === "/v1/managers/store/orders") {
        const id = url.searchParams.get("order_id");
        return answer(200, {
          orders: store.orders.filter((order) => String(order.id) === id),
        });
      }
      return answer(404, {});
    },
  };
});

const { appRouter } = await import("../index");
const { encryptWorkspaceSecret } =
  await import("../modules/tools/secrets-vault");
const service = await import("../modules/integrations/zid/service");
const { drainIngestionJobs } = await import("./knowledge-worker");
const { connectShopifyShop } =
  await import("../modules/integrations/shopify/connection");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY_MS = 24 * 3600 * 1000;
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `zid-${label}-${RUN_ID}@example.com`;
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
    body: { name: `Zid ${label}`, slug: `zid-${label}-${RUN_ID}` },
  });
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  const [row] = await db
    .insert(agent)
    .values({ workspaceId: id, name: `Agent ${label}`, slug: `a-${label}` })
    .returning({ id: agent.id });
  return { orgId: id, agentId: row!.id };
}

const connect = (owner: Actor, workspaceId: string, manager: string) => {
  zid.install = manager;
  return call(
    owner,
    `/api/integrations/zid/callback?code=code-${RUN_ID}&state=${encodeURIComponent(
      service.createZidState(
        { workspaceId, userId: owner.id },
        "zid-client-secret-for-tests",
      ),
    )}`,
  );
};

const secretNamesOf = async (workspaceId: string) =>
  (
    await db
      .select({ name: workspaceSecret.name })
      .from(workspaceSecret)
      .where(eq(workspaceSecret.workspaceId, workspaceId))
  )
    .map((row) => row.name)
    .sort();

const zidSourcesOf = async (workspaceId: string) =>
  (
    await db
      .select()
      .from(dataSource)
      .where(eq(dataSource.workspaceId, workspaceId))
  ).filter((row) => row.metadata?.integration === "zid");

const postWebhook = (
  body: unknown,
  options: { event?: string; authorization?: string } = {},
) =>
  appRouter.request(
    `${ORIGIN}/api/integrations/zid/webhook${
      options.event ? `?event=${options.event}` : ""
    }`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization:
          options.authorization ??
          service.zidWebhookAuthorization(WEBHOOK_SECRET),
      },
      body: JSON.stringify(body),
    },
  );

const uninstall = (storeId: number) =>
  postWebhook({
    app_id: 1292,
    store_id: storeId,
    status: "uninstall",
    event_name: "app.market.application.uninstall",
  });

const base = (orgId: string) => `/api/organizations/${orgId}/integrations/zid`;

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

describe("Zid OAuth install", () => {
  it("reports a configured, unconnected app and refuses to sync", async () => {
    const status = await call(ownerA, base(wsA.orgId));
    expect(await status.json()).toMatchObject({
      configured: true,
      connected: false,
      sources: [],
    });
    const sync = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(sync.status).toBe(404);
    expect(await sync.json()).toMatchObject({ code: "zid.not_connected" });
  });

  it("install returns a Zid authorize URL bound to the workspace and user", async () => {
    const res = await call(ownerA, `${base(wsA.orgId)}/install`, { body: {} });
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { url: string }).url);
    expect(url.host).toBe("oauth.zid.sa");
    expect(url.searchParams.get("redirect_uri")).toMatch(
      /\/api\/integrations\/zid\/callback$/,
    );
    expect(
      service.verifyZidState(
        url.searchParams.get("state") ?? "",
        "zid-client-secret-for-tests",
      ),
    ).toMatchObject({ workspaceId: wsA.orgId, userId: ownerA.id });
  });

  it("refuses a callback started by another user", async () => {
    zid.install = "manager-a";
    const res = await call(
      ownerB,
      `/api/integrations/zid/callback?code=c&state=${encodeURIComponent(
        service.createZidState(
          { workspaceId: wsA.orgId, userId: ownerA.id },
          "zid-client-secret-for-tests",
        ),
      )}`,
    );
    expect(res.status).toBe(403);
    expect(await secretNamesOf(wsA.orgId)).toEqual([]);
  });

  it("stores the tokens and store marker, and subscribes product and order webhooks", async () => {
    zid.requests.length = 0;
    const res = await connect(ownerA, wsA.orgId, "manager-a");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `${ORIGIN}/dashboard/zid-a-${RUN_ID}/settings/integrations?zid=connected`,
    );
    expect(await secretNamesOf(wsA.orgId)).toEqual(
      [
        service.ZID_AUTHORIZATION_SECRET,
        service.ZID_MANAGER_TOKEN_SECRET,
        service.ZID_REFRESH_TOKEN_SECRET,
        service.ZID_TOKEN_EXPIRES_AT_SECRET,
        service.ZID_TOKEN_ISSUED_AT_SECRET,
        service.ZID_STORE_ID_SECRET,
        service.zidStoreMarker("3001"),
      ].sort(),
    );
    // Stored encrypted, never in plain text.
    const rows = await db
      .select({ value: workspaceSecret.encryptedValue })
      .from(workspaceSecret)
      .where(eq(workspaceSecret.workspaceId, wsA.orgId));
    for (const row of rows) expect(row.value).not.toContain("manager-a");

    const subscriptions = zid.requests.filter(
      (request) =>
        request.method === "POST" &&
        request.url.endsWith("/v1/managers/webhooks"),
    );
    expect(
      subscriptions.map((request) => JSON.parse(request.body ?? "{}")),
    ).toEqual(
      [...service.ZID_PRODUCT_EVENTS, ...service.ZID_ORDER_EVENTS].map(
        (event) =>
          expect.objectContaining({
            event,
            username: "baynun",
            password: WEBHOOK_SECRET,
            target_url: expect.stringContaining(
              `/api/integrations/zid/webhook?event=${event}&store=3001`,
            ),
          }),
      ),
    );
    const [audit] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, wsA.orgId),
          eq(auditEvent.action, "integration.zid_connected"),
        ),
      );
    expect(audit).toMatchObject({ actorId: ownerA.id, resourceId: "3001" });
  });
});

describe("Zid catalog sync", () => {
  it("syncs published products and the store into the agent's knowledge", async () => {
    zid.requests.length = 0;
    const res = await call(ownerA, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(res.status).toBe(202);
    sourceA = ((await res.json()) as { sourceId: string }).sourceId;
    // Nothing is read inside the request.
    expect(zid.requests).toEqual([]);

    const outcomes = await drainIngestionJobs(wsA.orgId);
    expect(outcomes).toMatchObject([{ sourceId: sourceA, status: "ready" }]);
    const [source] = await zidSourcesOf(wsA.orgId);
    expect(source).toMatchObject({
      id: sourceA,
      agentId: wsA.agentId,
      name: "https://ward.zid.store/",
      status: "ready",
      metadata: expect.objectContaining({
        integration: "zid",
        productsCount: 1,
      }),
    });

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
    expect(text).not.toContain("Secret staff bouquet");
    // Only A's tokens, only Zid's API host.
    for (const request of zid.requests) {
      expect(new URL(request.url).host).toBe("api.zid.sa");
      expect(request.headers["x-manager-token"]).toBe("manager-a");
    }

    const status = (await (await call(ownerA, base(wsA.orgId))).json()) as {
      connected: boolean;
      sources: Record<string, unknown>[];
    };
    expect(status.connected).toBe(true);
    expect(status.sources).toEqual([
      expect.objectContaining({
        id: sourceA,
        agentName: "Agent a",
        productsCount: 1,
        isSyncing: false,
      }),
    ]);
  });

  it("refreshes an old token set once before reading", async () => {
    const issued = String(Date.now() - 400 * DAY_MS);
    await db
      .update(workspaceSecret)
      .set({
        encryptedValue: encryptWorkspaceSecret(
          wsA.orgId,
          service.ZID_TOKEN_ISSUED_AT_SECRET,
          issued,
        ),
      })
      .where(
        and(
          eq(workspaceSecret.workspaceId, wsA.orgId),
          eq(workspaceSecret.name, service.ZID_TOKEN_ISSUED_AT_SECRET),
        ),
      );
    zid.requests.length = 0;
    const lookups = await Promise.all(
      [1, 2].map(async () =>
        call(ownerA, `${base(wsA.orgId)}/orders/lookup`, {
          body: { orderNumber: "60407024", phone: "0557777777" },
        }),
      ),
    );
    expect(lookups.map((res) => res.status)).toEqual([200, 200]);
    const refreshes = zid.requests.filter((request) =>
      request.url.startsWith("https://oauth.zid.sa/oauth/token"),
    );
    expect(refreshes).toHaveLength(1);
  });

  it("never lets another workspace read or sync A's store", async () => {
    const lookup = await call(ownerB, `${base(wsA.orgId)}/orders/lookup`, {
      body: { orderNumber: "60407024", phone: "0557777777" },
    });
    expect(lookup.status).toBe(403);
    const sync = await call(ownerB, `${base(wsA.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(sync.status).toBe(403);
    // B is not connected: A's agent id in B's workspace is not found.
    const own = await call(ownerB, `${base(wsB.orgId)}/sync`, {
      body: { agentId: wsA.agentId },
    });
    expect(own.status).toBe(404);
  });
});

describe("Zid order lookup", () => {
  it("answers the order when the phone matches, and a mismatch as not found", async () => {
    const found = await call(ownerA, `${base(wsA.orgId)}/orders/lookup`, {
      body: { orderNumber: "#60407024", phone: "+966 55 777 7777" },
    });
    expect(found.status).toBe(200);
    expect(await found.json()).toMatchObject({
      order: { referenceId: "60407024", status: "Delivered", total: 230 },
    });
    const mismatch = await call(ownerA, `${base(wsA.orgId)}/orders/lookup`, {
      body: { orderNumber: "60407024", phone: "0551111111" },
    });
    expect(mismatch.status).toBe(404);
  });
});

describe("Zid webhooks", () => {
  it("rejects a delivery without the registered Basic auth", async () => {
    const res = await postWebhook(
      { store_id: 3001 },
      { event: "product.update", authorization: "Basic d3Jvbmc6d3Jvbmc=" },
    );
    expect(res.status).toBe(401);
    const missing = await appRouter.request(
      `${ORIGIN}/api/integrations/zid/webhook`,
      { method: "POST", body: JSON.stringify({ store_id: 3001 }) },
    );
    expect(missing.status).toBe(401);
  });

  it("asks for a re-read of the synced store after a product change", async () => {
    const res = await postWebhook(
      { id: "p-1", store_id: 3001, name: { en: "Rose box" } },
      { event: "product.update" },
    );
    expect(res.status).toBe(200);
    const requests = await db
      .select()
      .from(sallaResyncRequest)
      .where(eq(sallaResyncRequest.sourceId, sourceA));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.workspaceId).toBe(wsA.orgId);
  });

  it("reads the store from the target URL when the body has none", async () => {
    await db
      .delete(sallaResyncRequest)
      .where(eq(sallaResyncRequest.sourceId, sourceA));
    const res = await appRouter.request(
      `${ORIGIN}/api/integrations/zid/webhook?event=product.delete&store=3001`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: service.zidWebhookAuthorization(WEBHOOK_SECRET),
        },
        body: JSON.stringify({ id: "p-1" }),
      },
    );
    expect(res.status).toBe(200);
    expect(
      await db
        .select()
        .from(sallaResyncRequest)
        .where(eq(sallaResyncRequest.sourceId, sourceA)),
    ).toHaveLength(1);
  });

  it("acknowledges other events and unknown stores without changes", async () => {
    expect(
      (await postWebhook({ store_id: 3001 }, { event: "customer.login" }))
        .status,
    ).toBe(200);
    expect((await uninstall(999_999)).status).toBe(200);
    // No store anywhere: acknowledged, so Zid does not count a failure.
    expect(
      (await postWebhook({ id: "p-1" }, { event: "product.update" })).status,
    ).toBe(200);
    expect(await zidSourcesOf(wsA.orgId)).toHaveLength(1);
  });

  it("keeps a connection whose tokens still work (a late uninstall retry)", async () => {
    const res = await uninstall(3001);
    expect(res.status).toBe(200);
    expect(await zidSourcesOf(wsA.orgId)).toHaveLength(1);
    expect(await secretNamesOf(wsA.orgId)).toContain(
      service.zidStoreMarker("3001"),
    );
  });

  it("keeps the connection and fails the delivery while Zid is down", async () => {
    zid.down = true;
    try {
      const res = await uninstall(3001);
      // A server error: Zid retries the delivery later.
      expect(res.status).toBeGreaterThanOrEqual(500);
    } finally {
      zid.down = false;
    }
    expect(await zidSourcesOf(wsA.orgId)).toHaveLength(1);
    expect(await secretNamesOf(wsA.orgId)).toContain(
      service.zidStoreMarker("3001"),
    );
  });

  it("keeps a reconnect made while the uninstall was being checked", async () => {
    zid.revoked.add("manager-a");
    // The owner connects the store again while the old tokens are checked.
    zid.onRevokedProfile = async () => {
      await db
        .update(workspaceSecret)
        .set({ createdAt: sql`now() + interval '1 second'` })
        .where(
          and(
            eq(workspaceSecret.workspaceId, wsA.orgId),
            eq(workspaceSecret.name, service.zidStoreMarker("3001")),
          ),
        );
    };
    try {
      expect((await uninstall(3001)).status).toBe(200);
    } finally {
      zid.onRevokedProfile = null;
      zid.revoked.delete("manager-a");
    }
    expect(await zidSourcesOf(wsA.orgId)).toHaveLength(1);
    expect(await secretNamesOf(wsA.orgId)).toContain(
      service.zidStoreMarker("3001"),
    );
  });

  it("uninstall removes the tokens and the synced catalog, and audits it", async () => {
    zid.revoked.add("manager-a");
    const res = await uninstall(3001);
    expect(res.status).toBe(200);
    expect(await secretNamesOf(wsA.orgId)).toEqual([]);
    expect(await zidSourcesOf(wsA.orgId)).toEqual([]);
    expect(
      await db
        .select({ id: documentChunk.id })
        .from(documentChunk)
        .where(eq(documentChunk.sourceId, sourceA)),
    ).toEqual([]);
    const [entry] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, wsA.orgId),
          eq(auditEvent.action, "integration.zid_uninstalled"),
        ),
      )
      .orderBy(desc(auditEvent.createdAt));
    expect(entry).toMatchObject({
      actorType: "webhook",
      diff: { storeId: "3001", sources: 1 },
    });
    zid.revoked.delete("manager-a");
  });
});

describe("Zid disconnect and one workspace per store", () => {
  it("disconnect removes the workspace's tokens and synced catalog", async () => {
    expect((await connect(ownerB, wsB.orgId, "manager-b")).status).toBe(302);
    await call(ownerB, `${base(wsB.orgId)}/sync`, {
      body: { agentId: wsB.agentId },
    });
    await drainIngestionJobs(wsB.orgId);
    expect(await zidSourcesOf(wsB.orgId)).toHaveLength(1);

    const res = await call(ownerB, base(wsB.orgId), { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(await secretNamesOf(wsB.orgId)).toEqual([]);
    expect(await zidSourcesOf(wsB.orgId)).toEqual([]);
    expect(await (await call(ownerB, base(wsB.orgId))).json()).toMatchObject({
      connected: false,
      sources: [],
    });
  });

  it("moves a store to the workspace that connects it last, and clears the other", async () => {
    const from = await createWorkspace(ownerA, "x");
    const to = await createWorkspace(ownerB, "y");
    expect((await connect(ownerA, from.orgId, "manager-a")).status).toBe(302);
    await call(ownerA, `${base(from.orgId)}/sync`, {
      body: { agentId: from.agentId },
    });
    await drainIngestionJobs(from.orgId);
    expect(await zidSourcesOf(from.orgId)).toHaveLength(1);

    expect((await connect(ownerB, to.orgId, "manager-a")).status).toBe(302);
    expect(await secretNamesOf(from.orgId)).toEqual([]);
    expect(await zidSourcesOf(from.orgId)).toEqual([]);
    expect(await secretNamesOf(to.orgId)).toContain(
      service.zidStoreMarker("3001"),
    );
    const [audit] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, from.orgId),
          eq(auditEvent.action, "integration.zid_disconnected"),
        ),
      );
    expect(audit).toMatchObject({
      actorType: "system",
      actorId: null,
      diff: { reason: "connected_elsewhere", sources: 1 },
    });
  });

  it("the database refuses one store marker in two workspaces", async () => {
    const marker = service.zidStoreMarker(`dup-${RUN_ID}`);
    await db.insert(workspaceSecret).values({
      workspaceId: wsA.orgId,
      name: marker,
      encryptedValue: encryptWorkspaceSecret(wsA.orgId, marker, "x"),
    });
    await expect(
      db.insert(workspaceSecret).values({
        workspaceId: wsB.orgId,
        name: marker,
        encryptedValue: encryptWorkspaceSecret(wsB.orgId, marker, "x"),
      }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
    await db.delete(workspaceSecret).where(eq(workspaceSecret.name, marker));
  });

  it("reconnecting to another store drops the old store's catalog", async () => {
    const ws = await createWorkspace(ownerA, "c");
    expect((await connect(ownerA, ws.orgId, "manager-b")).status).toBe(302);
    await call(ownerA, `${base(ws.orgId)}/sync`, {
      body: { agentId: ws.agentId },
    });
    await drainIngestionJobs(ws.orgId);
    expect(await zidSourcesOf(ws.orgId)).toHaveLength(1);

    // The same store again: nothing is lost.
    expect((await connect(ownerA, ws.orgId, "manager-b")).status).toBe(302);
    expect(await zidSourcesOf(ws.orgId)).toHaveLength(1);

    // Another store (taken from its last workspace): the old catalog goes.
    expect((await connect(ownerA, ws.orgId, "manager-a")).status).toBe(302);
    expect(await zidSourcesOf(ws.orgId)).toEqual([]);
    const names = await secretNamesOf(ws.orgId);
    expect(names).toContain(service.zidStoreMarker("3001"));
    expect(names).not.toContain(service.zidStoreMarker("3002"));
  });
});

const trialOf = async (workspaceId: string) =>
  (
    await db
      .select({ trialEndsAt: organization.trialEndsAt })
      .from(organization)
      .where(eq(organization.id, workspaceId))
  )[0]?.trialEndsAt;

describe("Zid store trial (#669)", () => {
  it("ends a new email's trial when its store already had one", async () => {
    // New emails: Better Auth starts each one's own 14-day trial.
    const firstOwner = await signIn("trial-1");
    const newEmail = await signIn("trial-2");
    const first = await createWorkspace(firstOwner, "t1");
    const second = await createWorkspace(newEmail, "t2");
    const firstTrial = await trialOf(first.orgId);
    expect(firstTrial!.getTime()).toBeGreaterThan(Date.now() + 13 * DAY_MS);
    expect((await trialOf(second.orgId))!.getTime()).toBeGreaterThan(
      Date.now() + 13 * DAY_MS,
    );

    expect((await connect(firstOwner, first.orgId, "manager-t")).status).toBe(
      302,
    );
    expect(await trialOf(first.orgId)).toEqual(firstTrial);

    const before = Date.now();
    expect((await connect(newEmail, second.orgId, "manager-t")).status).toBe(
      302,
    );
    const ended = await trialOf(second.orgId);
    expect(ended!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(ended!.getTime()).toBeLessThanOrEqual(Date.now());
    const [audit] = await db
      .select({ diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, second.orgId),
          eq(auditEvent.action, "integration.zid_connected"),
        ),
      );
    expect(audit?.diff).toEqual({
      storeId: String(TRIAL_STORE_ID),
      trialEnded: true,
    });
  });
});

describe("Zid takeovers at once (#692)", () => {
  /** Which workspace holds each store, by its marker. */
  const storeOwners = async (storeIds: string[]) =>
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
              storeIds.map((id) => service.zidStoreMarker(id)),
            ),
          )
      ).map((row) => [row.name, row.workspaceId]),
    );

  it("lets two workspaces take over each other's stores at once", async () => {
    const x = await createWorkspace(ownerA, "sx");
    const y = await createWorkspace(ownerB, "sy");
    expect((await connect(ownerA, x.orgId, "manager-a")).status).toBe(302);
    expect((await connect(ownerB, y.orgId, "manager-b")).status).toBe(302);

    // A sanity check, not a regression test for #692 (it passes without
    // the fix): the sorted token locks already run the two swaps one at a
    // time, so only the first reaches its audit event while the hold is
    // on; the second waits behind it on a token lock (waitFor counts it).
    // The cross-provider test below is the one that proves the fix.
    const hold = await holdAuditChains([x.orgId, y.orgId]);
    try {
      const xTakesY = connect(ownerA, x.orgId, "manager-b");
      await hold.waitFor(1);
      const yTakesX = connect(ownerB, y.orgId, "manager-a");
      await hold.waitFor(2);
      hold.release();
      await hold.done;
      const results = await Promise.all([xTakesY, yTakesX]);
      expect(results.map((res) => res.status)).toEqual([302, 302]);
    } finally {
      hold.release();
      await hold.done.catch(() => undefined);
    }

    expect(await storeOwners(["3001", "3002"])).toEqual(
      new Map([
        [service.zidStoreMarker("3001"), y.orgId],
        [service.zidStoreMarker("3002"), x.orgId],
      ]),
    );
  });

  it("takes a store while the other workspace takes a Shopify shop back", async () => {
    const shop = `zid-cross-${RUN_ID}.myshopify.com`;
    const w1 = await createWorkspace(ownerA, "c1");
    const w2 = await createWorkspace(ownerB, "c2");
    expect((await connect(ownerB, w2.orgId, "manager-a")).status).toBe(302);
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
      const zidMove = connect(ownerA, w1.orgId, "manager-a");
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
      const results = await Promise.allSettled([zidMove, shopifyMove]);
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

    expect(await storeOwners(["3001"])).toEqual(
      new Map([[service.zidStoreMarker("3001"), w1.orgId]]),
    );
    const [shopOwner] = await db
      .select({ workspaceId: shopifyConnection.workspaceId })
      .from(shopifyConnection)
      .where(eq(shopifyConnection.shop, shop));
    expect(shopOwner?.workspaceId).toBe(w2.orgId);
  });
});
