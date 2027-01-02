import { Hono } from "hono";
/**
 * Issue #107: Messenger and Instagram DMs. Real HTTP through Hono with Better
 * Auth sessions; the Graph API is the real plain-fetch client over a fake
 * `fetch` that answers with recorded Graph responses (fixtures/meta), and the
 * webhook receives recorded deliveries signed like Meta signs them. Any real
 * call to graph.facebook.com fails the test. Model gateway and retrieval are
 * mocked (no AI calls); AI turns run through an injected scheduler so the
 * tests can await them.
 */
import { readFileSync } from "node:fs";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  automationEvent,
  automationRule,
  automationRuleRun,
  cannedResponse,
  contact,
  conversation,
  inboxMacro,
  message,
  metaChannel,
  metaOAuthSelection,
  organization,
  shopifyConnection,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { appRouter } from "../index";
import { requestBodyLimit } from "../modules/abuse/body-limit";
import {
  checkAndConsumeRateLimits,
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
} from "../modules/abuse/rate-limiter";
import {
  createFetchMetaClient,
  metaSimulator,
  setMetaClientForTest,
} from "../modules/channels/meta/client";
import {
  setMetaAppConfigForTest,
  setMetaSimulatorEnabledForTest,
} from "../modules/channels/meta/config";
import {
  deliverPendingMetaReplies,
  sweepMetaOutbox,
} from "../modules/channels/meta/outbound";
import { createMetaWebhookRouter } from "../modules/channels/meta/router";
import {
  processAutomationEvent,
  processDueAutomationEvents,
} from "../modules/inbox/automation-worker";
import { connectShopifyShop } from "../modules/integrations/shopify/connection";
import { decryptWorkspaceSecret } from "../modules/tools/secrets-vault";
import { computeMetaSignature } from "../modules/whatsapp/service";
import { onError } from "../utils/on-error";
import { holdAuditChains } from "./audit-chain-hold";
import {
  handedOff,
  MEDIA_NOTICE,
  mediaNoticesOf,
  repliesOf,
  staffStateOf,
  TEAM_REPLY,
  withAgentStatus,
} from "./staff-alerts";

import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "We open at 9.";

const spy = vi.hoisted(() => ({
  modelCalls: [] as StreamGenerationInput[],
}));

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () => ({
      calculateCost: () => 0.001,
      streamText: async (input: StreamGenerationInput) => {
        spy.modelCalls.push(input);
        return {
          toUIMessageStreamResponse: () =>
            actual.createStaticStreamResponse(AI_TEXT, async () => {
              await input.onFinish?.({
                model: input.model,
                text: AI_TEXT,
                promptTokens: 10,
                completionTokens: 5,
                durationMs: 1,
                ttftMs: 1,
              });
            }),
          textStream: (async function* () {
            yield AI_TEXT;
          })(),
          getMetrics: async () => ({
            promptTokens: 10,
            completionTokens: 5,
            estimatedCostUsd: 0.001,
            latencyMs: 1,
          }),
        };
      },
    }),
  };
});

vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/retrieval/retrieval-service")
    >();
  return {
    ...actual,
    retrieveWorkspaceChunks: async () => ({
      chunks: [
        {
          chunkId: "chunk-fake",
          score: 0.99,
          denseScore: 0.99,
          content: "Opening hours: 9 to 5.",
          sourceId: "src-fake",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

// ---------------------------------------------------------------------------
// Recorded Graph API
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function fixture(name: string): Json {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/meta/${name}.json`, import.meta.url), {
      encoding: "utf8",
    }),
  ) as Json;
}

type GraphRoute =
  | "code"
  | "extend"
  | "accounts"
  | "page"
  | "subscribe"
  | "unsubscribe"
  | "send";

interface GraphRequest {
  route: GraphRoute;
  method: string;
  path: string;
  token: string | null;
  query: Record<string, string>;
  body: Json | null;
}

const graph = {
  requests: [] as GraphRequest[],
  // Per-route queue of recorded answers that replace the default once.
  overrides: new Map<GraphRoute, Array<{ status: number; body: Json }>>(),
  // What `/me/accounts` answers for the next OAuth connect.
  pages: [] as Json[],
  // Holds the next send until released; it reaches Meta (is recorded) only
  // then, like a slow request overtaken by a later one.
  holdNext: null as { reached: () => void; release: Promise<void> } | null,
};

const DEFAULT_ANSWERS: Record<
  Exclude<GraphRoute, "accounts" | "page">,
  string
> = {
  code: "oauth-access-token",
  extend: "oauth-long-lived-token",
  subscribe: "subscribed-apps",
  unsubscribe: "subscribed-apps",
  send: "send-message",
};

function override(route: GraphRoute, name: string, status: number) {
  const queue = graph.overrides.get(route) ?? [];
  queue.push({ status, body: fixture(name) });
  graph.overrides.set(route, queue);
}

function jsonResponse(status: number, body: Json): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function graphApi(url: string, init?: RequestInit): Promise<Response> {
  const parsed = new URL(url);
  if (parsed.hostname !== "graph.facebook.com") {
    throw new Error(`Unexpected Graph URL in test: ${url}`);
  }
  const path = parsed.pathname.replace(/^\/v\d+\.\d+/, "");
  const method = init?.method ?? "GET";
  let route: GraphRoute;
  if (path === "/oauth/access_token") {
    route =
      parsed.searchParams.get("grant_type") === "fb_exchange_token"
        ? "extend"
        : "code";
  } else if (path === "/me/accounts") {
    route = "accounts";
  } else if (/^\/\d+$/.test(path) && method === "GET") {
    route = "page";
  } else if (/^\/\d+\/subscribed_apps$/.test(path)) {
    route = method === "DELETE" ? "unsubscribe" : "subscribe";
  } else if (/^\/\d+\/messages$/.test(path)) {
    route = "send";
  } else {
    throw new Error(`No recorded answer for ${method} ${path}`);
  }
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const hold = route === "send" ? graph.holdNext : null;
  if (hold) {
    graph.holdNext = null;
    hold.reached();
    await hold.release;
  }
  graph.requests.push({
    route,
    method,
    path,
    token: headers.authorization?.replace(/^Bearer /, "") ?? null,
    query: Object.fromEntries(parsed.searchParams),
    body:
      typeof init?.body === "string" ? (JSON.parse(init.body) as Json) : null,
  });
  const queued = graph.overrides.get(route)?.shift();
  if (queued) return jsonResponse(queued.status, queued.body);
  if (route === "accounts") return jsonResponse(200, { data: graph.pages });
  if (route === "page") {
    return jsonResponse(200, { ...fixture("page-probe"), id: path.slice(1) });
  }
  return jsonResponse(200, fixture(DEFAULT_ANSWERS[route]));
}

const requestsOf = (route: GraphRoute) =>
  graph.requests.filter((r) => r.route === route);

const graphClient = createFetchMetaClient((url, init) => graphApi(url, init));

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-7);
const APP_SECRET = `meta-app-secret-${RUN_ID}-0123456789`;
const VERIFY_TOKEN = `meta-verify-${RUN_ID}-abcdefgh`;
const META_CONFIG = {
  appId: "1517776481860111",
  appSecret: APP_SECRET,
  verifyToken: VERIFY_TOKEN,
  baseUrl: ORIGIN,
};
const userIds: string[] = [];
const orgIds: string[] = [];
let seq = 0;

interface Actor {
  id: string;
  cookie: string;
}

const pendingTurns: Promise<void>[] = [];
const webhookApp = new Hono<{ Variables: { locale: string } }>()
  .basePath("/api")
  .use(requestBodyLimit)
  .route(
    "/channels/meta",
    createMetaWebhookRouter({
      schedule: (task) => pendingTurns.push(task()),
    }),
  )
  .onError(onError);

async function flushTurns() {
  while (pendingTurns.length > 0) {
    await Promise.all(pendingTurns.splice(0));
  }
}

async function signIn(label: string): Promise<Actor> {
  const email = `meta-${label}-${RUN_ID}@example.com`;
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

function call(actor: Actor, method: string, path: string, body?: unknown) {
  return Promise.resolve(
    appRouter.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie: actor.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body:
        method === "GET" || method === "DELETE"
          ? undefined
          : JSON.stringify(body ?? {}),
    }),
  );
}

async function json<T = Json>(
  res: Response | Promise<Response>,
  status: number,
): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect({ status: r.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const { id } = await json<{ id: string }>(
    call(owner, "POST", "/api/auth/organization/create", { name: slug, slug }),
    200,
  );
  orgIds.push(id);
  return id;
}

const metaPath = (orgId: string, rest: string) =>
  `/api/organizations/${orgId}/channels/meta${rest}`;
const inboxPath = (orgId: string, conversationId: string) =>
  `/api/organizations/${orgId}/inbox/conversations/${conversationId}`;

/** A fresh numeric Meta id (Page, Instagram account or customer). */
function metaId(prefix: string): string {
  seq += 1;
  return `${prefix}${RUN_DIGITS}${String(seq).padStart(4, "0")}`;
}

interface GrantedPage {
  id: string;
  token: string;
  igId: string;
}

function grantedPage(): GrantedPage {
  const id = metaId("10");
  return { id, token: `EAAGpage${id}token`, igId: metaId("1784") };
}

function accountsEntry(page: GrantedPage): Json {
  const [recorded] = fixture("me-accounts").data as Json[];
  return {
    ...recorded,
    id: page.id,
    access_token: page.token,
    instagram_business_account: { id: page.igId, username: "baynun.cafe" },
  };
}

/** The nonce cookie each started sign-in set, by its state. */
const nonces = new Map<string, string>();

async function startOAuth(owner: Actor, orgId: string, agentId: string) {
  const res = await call(owner, "POST", metaPath(orgId, "/oauth/start"), {
    agentId,
  });
  const { url } = await json<{ url: string }>(res, 200);
  const dialog = new URL(url);
  const cookie = res.headers
    .getSetCookie()
    .find((entry) => entry.startsWith("meta_oauth_nonce="));
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/Path=\/api\/channels\/meta\/oauth/);
  nonces.set(
    dialog.searchParams.get("state")!,
    cookie!.split(";")[0]!.slice("meta_oauth_nonce=".length),
  );
  return dialog;
}

/** Meta's redirect back, with the browser's nonce cookie unless given. */
function callback(
  actor: Actor,
  query: Record<string, string>,
  options: { nonce?: string | null } = {},
) {
  const nonce =
    options.nonce === undefined ? nonces.get(query.state ?? "") : options.nonce;
  return webhookApp.request(
    `${ORIGIN}/api/channels/meta/oauth/callback?${new URLSearchParams(query)}`,
    {
      headers: {
        cookie: nonce
          ? `${actor.cookie}; meta_oauth_nonce=${nonce}`
          : actor.cookie,
      },
    },
  );
}

/** Goes through the dialog: Meta returns with a code for `pages`. */
async function signInWithPages(
  owner: Actor,
  orgId: string,
  agentId: string,
  pages: GrantedPage[],
): Promise<URL> {
  const dialog = await startOAuth(owner, orgId, agentId);
  graph.pages = pages.map(accountsEntry);
  const res = await callback(owner, {
    code: `code-${metaId("")}`,
    state: dialog.searchParams.get("state")!,
  });
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location")!);
}

interface ConnectOutcome {
  status: string;
  connected: number;
  refreshed: number;
  messengerOnly: number;
  taken: number;
  failed: number;
}

function confirmSelection(
  actor: Actor,
  orgId: string,
  selectionId: string,
  pageIds: string[],
) {
  return json<{ outcome: ConnectOutcome }>(
    call(actor, "POST", metaPath(orgId, `/selections/${selectionId}`), {
      pageIds,
    }),
    200,
  );
}

/** Signs in with `pages` and ticks `tick` (all of them by default). */
async function connectPages(
  owner: Actor,
  orgId: string,
  agentId: string,
  pages: GrantedPage[],
  tick: string[] = pages.map((page) => page.id),
): Promise<ConnectOutcome> {
  const back = await signInWithPages(owner, orgId, agentId, pages);
  expect(back.searchParams.get("meta")).toBe("select");
  const { outcome } = await confirmSelection(
    owner,
    orgId,
    back.searchParams.get("selection")!,
    tick,
  );
  return outcome;
}

async function disconnect(owner: Actor, orgId: string, pageId: string) {
  const row = await channelOf(pageId);
  await json(call(owner, "DELETE", metaPath(orgId, `/pages/${row!.id}`)), 200);
}

function auditsOf(workspaceId: string, action: string, resourceId: string) {
  return db
    .select()
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.action, action),
        eq(auditEvent.resourceId, resourceId),
      ),
    );
}

function staffReplies(conversationId: string) {
  return db
    .select({
      content: message.content,
      status: message.deliveryStatus,
      metadata: message.metadata,
    })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "human"),
      ),
    )
    .orderBy(asc(message.createdAt));
}

async function channelOf(pageId: string) {
  const [row] = await db
    .select()
    .from(metaChannel)
    .where(eq(metaChannel.pageId, pageId));
  return row;
}

/** Whether the workspace's trial is still running (issue #686). */
async function isTrialRunning(workspaceId: string) {
  const [row] = await db
    .select({ trialEndsAt: organization.trialEndsAt })
    .from(organization)
    .where(eq(organization.id, workspaceId));
  return (row?.trialEndsAt?.getTime() ?? 0) > Date.now();
}

async function postSigned(
  payload: unknown,
  options: { secret?: string; signature?: string | null; raw?: string } = {},
): Promise<Response> {
  const raw = options.raw ?? JSON.stringify(payload);
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const signature =
    options.signature === undefined
      ? computeMetaSignature(Buffer.from(raw), options.secret ?? APP_SECRET)
      : options.signature;
  if (signature !== null) headers["x-hub-signature-256"] = signature;
  const res = await webhookApp.request(`${ORIGIN}/api/channels/meta/webhook`, {
    method: "POST",
    headers,
    body: raw,
  });
  await flushTurns();
  return res;
}

/** A recorded delivery, re-addressed to an account, a customer and a mid. */
function recordedDm(
  name: string,
  opts: { accountId: string; senderId: string; at?: number; mid?: string },
): Json {
  const payload = fixture(name);
  const at = opts.at ?? Date.now();
  for (const entry of payload.entry as Json[]) {
    const recordedAccount = entry.id;
    entry.id = opts.accountId;
    for (const event of entry.messaging as Json[]) {
      const sender = event.sender as Json;
      const recipient = event.recipient as Json;
      // Echoes come from the account; everything else from the customer.
      const fromAccount = sender.id === recordedAccount;
      sender.id = fromAccount ? opts.accountId : opts.senderId;
      recipient.id = fromAccount ? opts.senderId : opts.accountId;
      event.timestamp = at;
      const msg = event.message as Json | undefined;
      const postback = event.postback as Json | undefined;
      const mid = opts.mid ?? `m_${metaId("")}`;
      if (msg?.mid) msg.mid = mid;
      if (postback?.mid) postback.mid = mid;
    }
  }
  return payload;
}

async function metaThread(
  workspaceId: string,
  channel: "messenger" | "instagram",
  senderId: string,
) {
  const convs = await db
    .select()
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.channel, channel),
      ),
    );
  const conv = convs.find((c) => c.visitorId.endsWith(`:${senderId}`));
  if (!conv) return null;
  const messages = await db
    .select()
    .from(message)
    .where(eq(message.conversationId, conv.id))
    .orderBy(asc(message.createdAt), asc(message.id));
  return { conversation: conv, messages };
}

let ownerA: Actor;
let adminA: Actor;
let memberA: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let slugA: string;
let agentA: string;
let agentB: string;
let pageA: GrantedPage;
let pageB: GrantedPage;
const realFetch = globalThis.fetch;

describe("Issue #107: Messenger and Instagram DMs", () => {
  beforeAll(async () => {
    // No test may reach the real Graph API.
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        String(input instanceof Request ? input.url : input).includes(
          "facebook.com",
        )
      ) {
        throw new Error("Real Meta call in a test");
      }
      return realFetch(input, init);
    });
    setMetaClientForTest(graphClient);
    setMetaAppConfigForTest(META_CONFIG);
    setMetaSimulatorEnabledForTest(false);

    [ownerA, adminA, memberA, ownerB] = await Promise.all([
      signIn("owner-a"),
      signIn("admin-a"),
      signIn("member-a"),
      signIn("owner-b"),
    ]);
    slugA = `meta-a-${RUN_ID}`;
    orgA = await createOrg(ownerA, slugA);
    orgB = await createOrg(ownerB, `meta-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: memberA.id, organizationId: orgA, role: "member" },
    });
    await auth.api.addMember({
      body: { userId: adminA.id, organizationId: orgA, role: "admin" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "meta-a", status: "active" },
        { workspaceId: orgB, name: "B", slug: "meta-b", status: "active" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
    pageA = grantedPage();
    pageB = grantedPage();
    await connectPages(ownerA, orgA, agentA, [pageA]);
    await connectPages(ownerB, orgB, agentB, [pageB]);
  }, 60_000);

  afterAll(async () => {
    setMetaClientForTest(null);
    setMetaAppConfigForTest(undefined);
    setMetaSimulatorEnabledForTest(null);
    vi.unstubAllGlobals();
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  beforeEach(() => {
    spy.modelCalls.length = 0;
    graph.overrides.clear();
    graph.holdNext = null;
    metaSimulator.reset();
  });

  describe("connecting a Page", () => {
    it("sends the owner to Meta's dialog with a signed state and the messaging scopes", async () => {
      const dialog = await startOAuth(ownerA, orgA, agentA);
      expect(dialog.origin).toBe("https://www.facebook.com");
      expect(dialog.pathname).toMatch(/^\/v\d+\.\d+\/dialog\/oauth$/);
      expect(dialog.searchParams.get("client_id")).toBe(META_CONFIG.appId);
      expect(dialog.searchParams.get("redirect_uri")).toBe(
        `${ORIGIN}/api/channels/meta/oauth/callback`,
      );
      expect(dialog.searchParams.get("scope")?.split(",")).toEqual(
        expect.arrayContaining([
          "pages_messaging",
          "instagram_manage_messages",
          "pages_manage_metadata",
        ]),
      );
      expect(dialog.searchParams.get("state")).toMatch(/^[\w-]+\.[\w-]+$/);

      // Members cannot connect; an agent of another workspace is unknown.
      await json(
        call(memberA, "POST", metaPath(orgA, "/oauth/start"), {
          agentId: agentA,
        }),
        403,
      );
      await json(
        call(ownerA, "POST", metaPath(orgA, "/oauth/start"), {
          agentId: agentB,
        }),
        404,
      );
    });

    it("stores each granted Page with its Instagram account, token encrypted, and subscribes it", async () => {
      const row = await channelOf(pageA.id);
      expect(row).toMatchObject({
        workspaceId: orgA,
        agentId: agentA,
        pageName: "مقهى النخيل",
        instagramAccountId: pageA.igId,
        instagramUsername: "baynun.cafe",
        status: "connected",
        sandbox: false,
      });
      expect(row!.pageTokenEncrypted).toMatch(/^v1:/);
      expect(row!.pageTokenEncrypted).not.toContain(pageA.token);
      expect(
        decryptWorkspaceSecret(
          orgA,
          `meta:${row!.id}:page_token`,
          row!.pageTokenEncrypted,
        ),
      ).toBe(pageA.token);

      // Code → short-lived token → long-lived token → Pages → subscription.
      const code = requestsOf("code").find(
        (r) =>
          r.query.redirect_uri === `${ORIGIN}/api/channels/meta/oauth/callback`,
      );
      expect(code?.query).toMatchObject({
        client_id: META_CONFIG.appId,
        client_secret: APP_SECRET,
      });
      expect(requestsOf("extend")[0]?.query).toMatchObject({
        grant_type: "fb_exchange_token",
        fb_exchange_token: fixture("oauth-access-token").access_token,
      });
      expect(requestsOf("accounts")[0]?.token).toBe(
        fixture("oauth-long-lived-token").access_token,
      );
      const subscribe = requestsOf("subscribe").find(
        (r) => r.path === `/${pageA.id}/subscribed_apps`,
      );
      expect(subscribe).toMatchObject({
        method: "POST",
        token: pageA.token,
        body: { subscribed_fields: "messages,messaging_postbacks" },
      });

      const list = await json<{ pages: Json[]; oauthConfigured: boolean }>(
        call(ownerA, "GET", metaPath(orgA, "/pages")),
        200,
      );
      expect(list.oauthConfigured).toBe(true);
      expect(list.pages).toEqual([
        expect.objectContaining({
          id: row!.id,
          pageId: pageA.id,
          instagramUsername: "baynun.cafe",
          status: "connected",
        }),
      ]);
      expect(JSON.stringify(list)).not.toContain(pageA.token);

      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "meta.page_connected"),
          ),
        );
      expect(audit?.resourceId).toBe(row!.id);
      expect(JSON.stringify(audit?.diff)).not.toContain(pageA.token);
    });

    it("returns to the channels page to tick the Pages, and connects only those", async () => {
      const keep = grantedPage();
      const skip = grantedPage();
      const subscribesBefore = requestsOf("subscribe").length;
      const back = await signInWithPages(ownerA, orgA, agentA, [keep, skip]);
      expect(back.pathname).toBe(`/dashboard/${slugA}/settings/channels`);
      expect(back.searchParams.get("meta")).toBe("select");
      const selectionId = back.searchParams.get("selection")!;
      // Nothing is connected or subscribed before the admin ticks.
      expect(await channelOf(keep.id)).toBeUndefined();
      expect(requestsOf("subscribe")).toHaveLength(subscribesBefore);

      // Kept for 15 minutes, bound to the admin, no token in the clear.
      const [stored] = await db
        .select()
        .from(metaOAuthSelection)
        .where(eq(metaOAuthSelection.id, selectionId));
      expect(stored).toMatchObject({
        workspaceId: orgA,
        userId: ownerA.id,
        agentId: agentA,
      });
      expect(stored!.pagesEncrypted).toMatch(/^v1:/);
      expect(stored!.pagesEncrypted).not.toContain(keep.token);
      const ttl = stored!.expiresAt.getTime() - Date.now();
      expect(ttl).toBeGreaterThan(14 * 60_000);
      expect(ttl).toBeLessThanOrEqual(15 * 60_000);

      const { selection } = await json<{ selection: { pages: Json[] } }>(
        call(ownerA, "GET", metaPath(orgA, `/selections/${selectionId}`)),
        200,
      );
      expect(selection.pages).toEqual([
        expect.objectContaining({
          pageId: keep.id,
          pageName: "مقهى النخيل",
          instagramUsername: "baynun.cafe",
          connected: false,
        }),
        expect.objectContaining({ pageId: skip.id, connected: false }),
      ]);
      expect(JSON.stringify(selection)).not.toContain(keep.token);
      // Another admin of the workspace, or a member, cannot use it.
      await json(
        call(adminA, "GET", metaPath(orgA, `/selections/${selectionId}`)),
        404,
      );
      await json(
        call(memberA, "GET", metaPath(orgA, `/selections/${selectionId}`)),
        403,
      );

      const { outcome } = await confirmSelection(ownerA, orgA, selectionId, [
        keep.id,
      ]);
      expect(outcome).toEqual({
        status: "connected",
        connected: 1,
        refreshed: 0,
        messengerOnly: 0,
        taken: 0,
        failed: 0,
      });
      expect(await channelOf(keep.id)).toMatchObject({ status: "connected" });
      expect(await channelOf(skip.id)).toBeUndefined();
      expect(
        requestsOf("subscribe")
          .slice(subscribesBefore)
          .map((r) => r.path),
      ).toEqual([`/${keep.id}/subscribed_apps`]);

      // Used once: gone.
      await json(
        call(ownerA, "POST", metaPath(orgA, `/selections/${selectionId}`), {
          pageIds: [skip.id],
        }),
        404,
      );
      expect(
        await db
          .select()
          .from(metaOAuthSelection)
          .where(eq(metaOAuthSelection.id, selectionId)),
      ).toEqual([]);
      await disconnect(ownerA, orgA, keep.id);
    });

    it("keeps a disconnected Page disconnected when Meta still grants it", async () => {
      const page = grantedPage();
      await connectPages(ownerA, orgA, agentA, [page]);
      await disconnect(ownerA, orgA, page.id);

      // The owner signs in again; Meta grants both Pages as before.
      const back = await signInWithPages(ownerA, orgA, agentA, [pageA, page]);
      const selectionId = back.searchParams.get("selection")!;
      const { selection } = await json<{ selection: { pages: Json[] } }>(
        call(ownerA, "GET", metaPath(orgA, `/selections/${selectionId}`)),
        200,
      );
      // Connected here: ticked. Disconnected here: left unticked.
      expect(selection.pages.map((p) => [p.pageId, p.connected])).toEqual([
        [pageA.id, true],
        [page.id, false],
      ]);
      const ticked = selection.pages
        .filter((p) => p.connected === true)
        .map((p) => String(p.pageId));
      const { outcome } = await confirmSelection(
        ownerA,
        orgA,
        selectionId,
        ticked,
      );
      expect(outcome).toMatchObject({ refreshed: 1, connected: 0 });
      expect(await channelOf(page.id)).toBeUndefined();
    });

    it("lets the admin drop a selection unused", async () => {
      const page = grantedPage();
      const back = await signInWithPages(ownerA, orgA, agentA, [page]);
      const selectionId = back.searchParams.get("selection")!;
      await json(
        call(ownerA, "DELETE", metaPath(orgA, `/selections/${selectionId}`)),
        200,
      );
      await json(
        call(ownerA, "GET", metaPath(orgA, `/selections/${selectionId}`)),
        404,
      );
      // An expired selection is gone too.
      const again = await signInWithPages(ownerA, orgA, agentA, [page]);
      const expiredId = again.searchParams.get("selection")!;
      await db
        .update(metaOAuthSelection)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(metaOAuthSelection.id, expiredId));
      await json(
        call(ownerA, "POST", metaPath(orgA, `/selections/${expiredId}`), {
          pageIds: [page.id],
        }),
        404,
      );
      expect(await channelOf(page.id)).toBeUndefined();
    });

    it("deletes expired selections (encrypted tokens) on the outbox sweep", async () => {
      const page = grantedPage();
      const live = await signInWithPages(ownerB, orgB, agentB, [page]);
      const liveId = live.searchParams.get("selection")!;
      // Nobody signs in after this one expires.
      const expired = await signInWithPages(ownerA, orgA, agentA, [page]);
      const expiredId = expired.searchParams.get("selection")!;
      await db
        .update(metaOAuthSelection)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(metaOAuthSelection.id, expiredId));

      const swept = await sweepMetaOutbox();
      expect(swept.expiredSelections).toBeGreaterThanOrEqual(1);
      const left = await db
        .select({ id: metaOAuthSelection.id })
        .from(metaOAuthSelection)
        .where(inArray(metaOAuthSelection.id, [expiredId, liveId]));
      expect(left.map((row) => row.id)).toEqual([liveId]);
      await json(
        call(ownerB, "DELETE", metaPath(orgB, `/selections/${liveId}`)),
        200,
      );
    });

    it("accepts a sign-in state once, in the browser that started it", async () => {
      const page = grantedPage();
      graph.pages = [accountsEntry(page)];
      const dialog = await startOAuth(ownerA, orgA, agentA);
      const state = dialog.searchParams.get("state")!;
      const before = requestsOf("code").length;

      // No nonce cookie (another browser), or someone else's.
      const other = (await startOAuth(ownerA, orgA, agentA)).searchParams.get(
        "state",
      )!;
      for (const nonce of [null, nonces.get(other)!]) {
        const res = await callback(ownerA, { code: "c", state }, { nonce });
        expect(res.status).toBe(400);
        expect(((await res.json()) as Json).code).toBe("meta.invalid_state");
      }
      expect(requestsOf("code")).toHaveLength(before);

      // The right cookie works once, and the callback clears it.
      const ok = await callback(ownerA, { code: "c", state });
      expect(ok.status).toBe(302);
      expect(
        ok.headers
          .getSetCookie()
          .find((entry) => entry.startsWith("meta_oauth_nonce=")),
      ).toMatch(/Max-Age=0/);
      expect(
        new URL(ok.headers.get("location")!).searchParams.get("meta"),
      ).toBe("select");
      // Replayed without the cleared cookie: refused, nothing exchanged.
      const replay = await callback(
        ownerA,
        { code: "c", state },
        { nonce: null },
      );
      expect(replay.status).toBe(400);
      expect(requestsOf("code")).toHaveLength(before + 1);
    });

    it("refuses a forged, expired or someone else's state", async () => {
      const dialog = await startOAuth(ownerA, orgA, agentA);
      const state = dialog.searchParams.get("state")!;
      const [payload, signature] = state.split(".") as [string, string];
      const tampered = JSON.parse(
        Buffer.from(payload, "base64url").toString("utf8"),
      ) as Json;
      tampered.workspaceId = orgB;
      const forged = `${Buffer.from(JSON.stringify(tampered)).toString("base64url")}.${signature}`;
      const before = requestsOf("code").length;

      expect(
        (await callback(ownerA, { code: "c", state: forged })).status,
      ).toBe(400);
      expect((await callback(ownerA, { code: "c", state: "x.y" })).status).toBe(
        400,
      );
      // B's owner replays A's state: not their workspace, not their sign-in.
      expect((await callback(ownerB, { code: "c", state })).status).toBe(403);
      // A member of A cannot finish an admin's connect.
      expect((await callback(memberA, { code: "c", state })).status).toBe(403);
      expect(requestsOf("code")).toHaveLength(before);
    });

    it("keeps nothing when the owner declines or Meta refuses the code", async () => {
      const page = grantedPage();
      const dialog = await startOAuth(ownerA, orgA, agentA);
      const denied = await callback(ownerA, {
        error: "access_denied",
        state: dialog.searchParams.get("state")!,
      });
      expect(
        new URL(denied.headers.get("location")!).searchParams.get("meta"),
      ).toBe("denied");

      override("code", "error-code-used", 400);
      graph.pages = [accountsEntry(page)];
      const failed = await callback(ownerA, {
        code: "used-code",
        state: (await startOAuth(ownerA, orgA, agentA)).searchParams.get(
          "state",
        )!,
      });
      expect(
        new URL(failed.headers.get("location")!).searchParams.get("meta"),
      ).toBe("failed");
      expect(await channelOf(page.id)).toBeUndefined();
    });

    it("moves an Instagram account to the Page Meta now links it to", async () => {
      const before = grantedPage();
      await connectPages(ownerA, orgA, agentA, [before]);
      const oldRow = (await channelOf(before.id))!;
      // The account was relinked in Meta to a Page that B connects now.
      const page = { ...grantedPage(), igId: before.igId };
      const outcome = await connectPages(ownerB, orgB, agentB, [page]);
      expect(outcome).toMatchObject({ connected: 1, messengerOnly: 0 });
      expect(await channelOf(page.id)).toMatchObject({
        workspaceId: orgB,
        instagramAccountId: before.igId,
        instagramUsername: "baynun.cafe",
      });
      expect(await channelOf(before.id)).toMatchObject({
        workspaceId: orgA,
        status: "connected",
        instagramAccountId: null,
        instagramUsername: null,
      });

      // Both workspaces audit it; A's trail names nothing of B.
      const [moved] = await auditsOf(orgA, "meta.instagram_moved", oldRow.id);
      expect(moved).toMatchObject({
        actorType: "system",
        actorId: null,
        diff: {
          pageId: before.id,
          instagramAccountId: before.igId,
          reason: "linked_to_another_page",
        },
      });
      expect(JSON.stringify(moved)).not.toContain(orgB);
      expect(JSON.stringify(moved)).not.toContain(ownerB.id);
      const newRow = (await channelOf(page.id))!;
      const [connected] = await auditsOf(
        orgB,
        "meta.page_connected",
        newRow.id,
      );
      expect(connected?.diff).toMatchObject({ instagramMoved: true });

      // The account's DMs now reach B only.
      const senderId = metaId("12");
      await postSigned(
        recordedDm("webhook-instagram-text", {
          accountId: before.igId,
          senderId,
        }),
      );
      expect(await metaThread(orgB, "instagram", senderId)).not.toBeNull();
      expect(await metaThread(orgA, "instagram", senderId)).toBeNull();
      await disconnect(ownerB, orgB, page.id);
      await disconnect(ownerA, orgA, before.id);
    });

    it("returns to the channels page when the connect fails midway", async () => {
      const [gone] = await db
        .insert(agent)
        .values({
          workspaceId: orgA,
          name: "Gone",
          slug: `meta-gone-${RUN_ID}`,
          status: "active",
        })
        .returning();
      const dialog = await startOAuth(ownerA, orgA, gone!.id);
      await db.delete(agent).where(eq(agent.id, gone!.id));
      const page = grantedPage();
      graph.pages = [accountsEntry(page)];
      const res = await callback(ownerA, {
        code: "c",
        state: dialog.searchParams.get("state")!,
      });
      expect(res.status).toBe(302);
      const back = new URL(res.headers.get("location")!);
      expect(back.pathname).toBe(`/dashboard/${slugA}/settings/channels`);
      expect(back.searchParams.get("meta")).toBe("failed");
      expect(await channelOf(page.id)).toBeUndefined();
    });

    it("never moves a Page whose token still works in another workspace", async () => {
      const subscribesBefore = requestsOf("subscribe").length;
      const outcome = await connectPages(ownerB, orgB, agentB, [pageA]);
      expect(outcome).toMatchObject({ status: "none", taken: 1 });
      // A's own token was checked, and nothing was subscribed for B.
      expect(requestsOf("page").at(-1)).toMatchObject({
        method: "GET",
        path: `/${pageA.id}`,
        token: pageA.token,
        query: { fields: "id" },
      });
      expect(requestsOf("subscribe")).toHaveLength(subscribesBefore);
      const row = await channelOf(pageA.id);
      expect(row).toMatchObject({ workspaceId: orgA, agentId: agentA });
      expect(
        decryptWorkspaceSecret(
          orgA,
          `meta:${row!.id}:page_token`,
          row!.pageTokenEncrypted,
        ),
      ).toBe(pageA.token);
    });

    it("moves a Page whose token is dead in its old workspace", async () => {
      const page = grantedPage();
      await connectPages(ownerA, orgA, agentA, [page]);
      const oldRow = (await channelOf(page.id))!;
      // A lost the Page; B's admin connects it with a fresh token.
      override("page", "error-invalid-token", 400);
      const fresh = { ...page, token: `${page.token}fresh` };
      const outcome = await connectPages(ownerB, orgB, agentB, [fresh]);
      expect(outcome).toMatchObject({ connected: 1, taken: 0 });
      expect(requestsOf("page").at(-1)).toMatchObject({
        path: `/${page.id}`,
        token: page.token,
      });

      const row = (await channelOf(page.id))!;
      expect(row).toMatchObject({
        workspaceId: orgB,
        agentId: agentB,
        status: "connected",
      });
      expect(row.id).not.toBe(oldRow.id);
      expect(
        decryptWorkspaceSecret(
          orgB,
          `meta:${row.id}:page_token`,
          row.pageTokenEncrypted,
        ),
      ).toBe(fresh.token);
      const listA = await json<{ pages: Json[] }>(
        call(ownerA, "GET", metaPath(orgA, "/pages")),
        200,
      );
      expect(listA.pages.map((p) => p.pageId)).not.toContain(page.id);

      // Both workspaces audit it; A's trail names nothing of B.
      const [released] = await auditsOf(orgA, "meta.page_released", oldRow.id);
      expect(released).toMatchObject({
        actorType: "system",
        diff: { pageId: page.id, reason: "token_revoked" },
      });
      expect(JSON.stringify(released)).not.toContain(orgB);
      expect(JSON.stringify(released)).not.toContain(ownerB.id);
      const [connected] = await auditsOf(orgB, "meta.page_connected", row.id);
      expect(connected?.diff).toMatchObject({
        movedFromAnotherWorkspace: true,
      });

      // The Page's DMs now reach B.
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: page.id, senderId }),
      );
      expect(await metaThread(orgB, "messenger", senderId)).not.toBeNull();
      expect(await metaThread(orgA, "messenger", senderId)).toBeNull();
      await disconnect(ownerB, orgB, page.id);
    });

    it("keeps a Page its old workspace reconnects while the move is probed", async () => {
      const page = grantedPage();
      await connectPages(ownerA, orgA, agentA, [page]);
      const oldRow = (await channelOf(page.id))!;
      override("page", "error-invalid-token", 400);
      const again = { ...page, token: `${page.token}again` };
      setMetaClientForTest({
        ...graphClient,
        probePage: async (pageId, token) => {
          const answer = await graphClient.probePage(pageId, token);
          // A's admin reconnects the Page, fresh token, before B moves it.
          await connectPages(ownerA, orgA, agentA, [again]);
          return answer;
        },
      });
      try {
        const outcome = await connectPages(ownerB, orgB, agentB, [
          { ...page, token: `${page.token}fresh` },
        ]);
        expect(outcome).toMatchObject({ status: "none", taken: 1 });
      } finally {
        setMetaClientForTest(graphClient);
      }
      const row = (await channelOf(page.id))!;
      expect(row).toMatchObject({
        id: oldRow.id,
        workspaceId: orgA,
        status: "connected",
      });
      expect(
        decryptWorkspaceSecret(
          orgA,
          `meta:${row.id}:page_token`,
          row.pageTokenEncrypted,
        ),
      ).toBe(again.token);
      expect(
        await auditsOf(orgA, "meta.page_released", oldRow.id),
      ).toHaveLength(0);
      await disconnect(ownerA, orgA, page.id);
    });

    it("writes nothing when Meta refuses a reconnect's subscription", async () => {
      const page = grantedPage();
      await connectPages(ownerA, orgA, agentA, [page]);
      const before = (await channelOf(page.id))!;
      const audits = await db
        .select({ id: auditEvent.id })
        .from(auditEvent)
        .where(eq(auditEvent.resourceId, before.id));

      override("subscribe", "error-invalid-token", 400);
      const relinked = {
        ...page,
        token: `${page.token}new`,
        igId: metaId("1784"),
      };
      const outcome = await connectPages(ownerA, orgA, agentA, [relinked]);
      expect(outcome).toMatchObject({ status: "none", failed: 1 });
      // Token and Instagram link untouched, no audit event either.
      expect(await channelOf(page.id)).toEqual(before);
      expect(
        await db
          .select({ id: auditEvent.id })
          .from(auditEvent)
          .where(eq(auditEvent.resourceId, before.id)),
      ).toEqual(audits);
      await disconnect(ownerA, orgA, page.id);
    });

    it("reports two admins connecting the same Page at once as connected and refreshed", async () => {
      const page = grantedPage();
      const byOwner = await signInWithPages(ownerA, orgA, agentA, [page]);
      const byAdmin = await signInWithPages(adminA, orgA, agentA, [page]);
      const outcomes = await Promise.all([
        confirmSelection(ownerA, orgA, byOwner.searchParams.get("selection")!, [
          page.id,
        ]),
        confirmSelection(adminA, orgA, byAdmin.searchParams.get("selection")!, [
          page.id,
        ]),
      ]);
      const kinds = outcomes
        .map(({ outcome }) =>
          outcome.connected
            ? "connected"
            : outcome.refreshed
              ? "refreshed"
              : "other",
        )
        .sort();
      expect(kinds).toEqual(["connected", "refreshed"]);
      expect(outcomes.every(({ outcome }) => outcome.taken === 0)).toBe(true);
      await disconnect(ownerA, orgA, page.id);
    });

    it("connects a Page for Messenger only when its Instagram account is taken mid-connect", async () => {
      const page = grantedPage();
      const back = await signInWithPages(ownerA, orgA, agentA, [page]);
      const clashPage = metaId("10");
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let inserted!: () => void;
      const atInsert = new Promise<void>((resolve) => {
        inserted = resolve;
      });
      // Another connect links the same Instagram account, not yet committed.
      let clashPid = 0;
      const clash = db.transaction(async (tx) => {
        const [self] = await tx.execute<{ pid: number }>(
          sql`select pg_backend_pid() as pid`,
        );
        clashPid = self?.pid ?? 0;
        await tx.insert(metaChannel).values({
          workspaceId: orgB,
          agentId: agentB,
          pageId: clashPage,
          pageTokenEncrypted: "not-a-real-ciphertext",
          instagramAccountId: page.igId,
          status: "connected",
        });
        inserted();
        await held;
      });
      try {
        await atInsert;
        const confirmed = confirmSelection(
          ownerA,
          orgA,
          back.searchParams.get("selection")!,
          [page.id],
        );
        // Wait until the connect is blocked by the clash itself (other
        // test files share the database, so any lock wait is not enough).
        let isBlocked = false;
        for (let i = 0; i < 200 && !isBlocked; i++) {
          const [waiting] = await db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity where ${clashPid}::int = any(pg_blocking_pids(pid))`,
          );
          isBlocked = (waiting?.n ?? 0) > 0;
          if (!isBlocked)
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(isBlocked).toBe(true);
        release();
        await clash;
        const { outcome } = await confirmed;
        expect(outcome).toMatchObject({
          status: "connected",
          connected: 1,
          messengerOnly: 1,
          taken: 0,
        });
        expect(await channelOf(page.id)).toMatchObject({
          workspaceId: orgA,
          instagramAccountId: null,
        });
      } finally {
        release();
        await clash.catch(() => undefined);
        await db.delete(metaChannel).where(eq(metaChannel.pageId, clashPage));
      }
      await disconnect(ownerA, orgA, page.id);
    });

    it("answers 503 while the Meta app is not configured", async () => {
      setMetaAppConfigForTest(null);
      try {
        const res = await json<{ code: string }>(
          call(ownerA, "POST", metaPath(orgA, "/oauth/start"), {
            agentId: agentA,
          }),
          503,
        );
        expect(res.code).toBe("meta.not_configured");
        const hook = await postSigned(
          recordedDm("webhook-messenger-text", {
            accountId: pageA.id,
            senderId: metaId("67"),
          }),
        );
        expect(hook.status).toBe(503);
      } finally {
        setMetaAppConfigForTest(META_CONFIG);
      }
    });
  });

  describe("takeovers at once (issue #692)", () => {
    /** Signs in with `pages` now; the returned confirm ticks them later. */
    async function selectPages(
      owner: Actor,
      orgId: string,
      agentId: string,
      pages: GrantedPage[],
    ) {
      const back = await signInWithPages(owner, orgId, agentId, pages);
      expect(back.searchParams.get("meta")).toBe("select");
      const selectionId = back.searchParams.get("selection")!;
      return () =>
        confirmSelection(
          owner,
          orgId,
          selectionId,
          pages.map((page) => page.id),
        ).then(({ outcome }) => outcome);
    }

    /** Runs `first`, then `second` once `first` waits on the hold. */
    async function runHeld<T, U>(
      first: () => Promise<T>,
      second: () => Promise<U>,
    ): Promise<[PromiseSettledResult<T>, PromiseSettledResult<U>]> {
      const hold = await holdAuditChains([orgA, orgB]);
      try {
        const a = first();
        await hold.waitFor(1);
        const b = second();
        await hold.waitFor(2);
        hold.release();
        await hold.done;
        return await Promise.allSettled([a, b] as const);
      } finally {
        hold.release();
        await hold.done.catch(() => undefined);
      }
    }

    it("lets two workspaces move each other's Instagram accounts at once", async () => {
      const pageX = grantedPage();
      const pageY = grantedPage();
      await connectPages(ownerA, orgA, agentA, [pageX]);
      await connectPages(ownerB, orgB, agentB, [pageY]);
      // Meta relinked each account to the other workspace's Page.
      const aRelinks = await selectPages(ownerA, orgA, agentA, [
        { ...pageX, igId: pageY.igId },
      ]);
      const bRelinks = await selectPages(ownerB, orgB, agentB, [
        { ...pageY, igId: pageX.igId },
      ]);

      const results = await runHeld(aRelinks, bRelinks);
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
      ]);
      for (const result of results) {
        if (result.status === "fulfilled") {
          expect(result.value).toMatchObject({ refreshed: 1, failed: 0 });
        }
      }
      expect(await channelOf(pageX.id)).toMatchObject({
        workspaceId: orgA,
        instagramAccountId: pageY.igId,
      });
      expect(await channelOf(pageY.id)).toMatchObject({
        workspaceId: orgB,
        instagramAccountId: pageX.igId,
      });
      await disconnect(ownerA, orgA, pageX.id);
      await disconnect(ownerB, orgB, pageY.id);
    });

    it("lets two workspaces take each other's dead-token Pages at once", async () => {
      const pageX = grantedPage();
      const pageY = grantedPage();
      await connectPages(ownerA, orgA, agentA, [pageX]);
      await connectPages(ownerB, orgB, agentB, [pageY]);
      const aTakesY = await selectPages(ownerA, orgA, agentA, [
        { ...pageY, token: `${pageY.token}fresh` },
      ]);
      const bTakesX = await selectPages(ownerB, orgB, agentB, [
        { ...pageX, token: `${pageX.token}fresh` },
      ]);
      // Both old tokens are dead when probed.
      override("page", "error-invalid-token", 400);
      override("page", "error-invalid-token", 400);

      const results = await runHeld(aTakesY, bTakesX);
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
      ]);
      for (const result of results) {
        if (result.status === "fulfilled") {
          expect(result.value).toMatchObject({ connected: 1, failed: 0 });
        }
      }
      expect(await channelOf(pageX.id)).toMatchObject({ workspaceId: orgB });
      expect(await channelOf(pageY.id)).toMatchObject({ workspaceId: orgA });
      await disconnect(ownerA, orgA, pageY.id);
      await disconnect(ownerB, orgB, pageX.id);
    });

    it("moves an Instagram account while the other workspace takes a Shopify shop", async () => {
      const shop = `meta-cross-${RUN_ID}.myshopify.com`;
      await connectShopifyShop({
        workspaceId: orgB,
        userId: ownerB.id,
        shop,
        accessToken: `shpat_${RUN_ID}`,
        authorizedAt: new Date(),
      });
      const pageX = grantedPage();
      await connectPages(ownerA, orgA, agentA, [pageX]);
      // B connects a Page Meta now links A's Instagram account to.
      const pageY = { ...grantedPage(), igId: pageX.igId };
      const bRelinks = await selectPages(ownerB, orgB, agentB, [pageY]);

      // A takes B's shop (B's audit chain, then A's) while B takes A's
      // Instagram account (A's audit chain, then B's).
      const results = await runHeld(
        () =>
          connectShopifyShop({
            workspaceId: orgA,
            userId: ownerA.id,
            shop,
            accessToken: `shpat_${RUN_ID}_2`,
            authorizedAt: new Date(),
          }),
        bRelinks,
      );
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
      ]);
      if (results[1].status === "fulfilled") {
        expect(results[1].value).toMatchObject({ connected: 1, failed: 0 });
      }
      const [shopOwner] = await db
        .select({ workspaceId: shopifyConnection.workspaceId })
        .from(shopifyConnection)
        .where(eq(shopifyConnection.shop, shop));
      expect(shopOwner?.workspaceId).toBe(orgA);
      expect(await channelOf(pageY.id)).toMatchObject({
        workspaceId: orgB,
        instagramAccountId: pageX.igId,
      });
      await disconnect(ownerA, orgA, pageX.id);
      await disconnect(ownerB, orgB, pageY.id);
      await db
        .delete(shopifyConnection)
        .where(eq(shopifyConnection.shop, shop));
    });
  });

  describe("trial key (issue #686)", () => {
    /** A new email's workspace: Better Auth starts its trial. */
    async function trialWorkspace(label: string) {
      const owner = await signIn(`trial-${label}`);
      const orgId = await createOrg(owner, `meta-trial-${label}-${RUN_ID}`);
      const [row] = await db
        .insert(agent)
        .values({
          workspaceId: orgId,
          name: label,
          slug: `meta-trial-${label}`,
          status: "active",
        })
        .returning({ id: agent.id });
      return { owner, orgId, agentId: row!.id };
    }

    it("ends a new email's trial on a Page another trial connected; a reconnect keeps it", async () => {
      const page = grantedPage();
      const first = await trialWorkspace("p1");
      expect(await isTrialRunning(first.orgId)).toBe(true);
      expect(
        await connectPages(first.owner, first.orgId, first.agentId, [page]),
      ).toMatchObject({ connected: 1 });
      // Reconnecting the Page from the same workspace changes nothing.
      expect(
        await connectPages(first.owner, first.orgId, first.agentId, [page]),
      ).toMatchObject({ refreshed: 1 });
      expect(await isTrialRunning(first.orgId)).toBe(true);

      // The workspace goes; the Page comes back under a new email.
      await db.delete(organization).where(eq(organization.id, first.orgId));
      const second = await trialWorkspace("p2");
      expect(
        await connectPages(second.owner, second.orgId, second.agentId, [
          { ...page, igId: metaId("1784") },
        ]),
      ).toMatchObject({ connected: 1 });
      expect(await isTrialRunning(second.orgId)).toBe(false);
      const row = (await channelOf(page.id))!;
      const [connected] = await auditsOf(
        second.orgId,
        "meta.page_connected",
        row.id,
      );
      expect(connected?.diff).toMatchObject({ trialEnded: true });
      await disconnect(second.owner, second.orgId, page.id);
    });

    it("ends it on an Instagram account another trial connected, under a new Page", async () => {
      const page = grantedPage();
      const first = await trialWorkspace("i1");
      await connectPages(first.owner, first.orgId, first.agentId, [page]);
      await db.delete(organization).where(eq(organization.id, first.orgId));

      const second = await trialWorkspace("i2");
      const outcome = await connectPages(
        second.owner,
        second.orgId,
        second.agentId,
        [{ ...grantedPage(), igId: page.igId }],
      );
      expect(outcome).toMatchObject({ connected: 1, messengerOnly: 0 });
      expect(await isTrialRunning(second.orgId)).toBe(false);
    });

    it("claims nothing for a Page that stays with another workspace", async () => {
      const page = grantedPage();
      const holder = await trialWorkspace("t1");
      await connectPages(holder.owner, holder.orgId, holder.agentId, [page]);
      const other = await trialWorkspace("t2");
      // The holder's token still works: the Page is taken, not connected.
      const outcome = await connectPages(
        other.owner,
        other.orgId,
        other.agentId,
        [{ ...page, igId: metaId("1784") }],
      );
      expect(outcome).toMatchObject({ status: "none", taken: 1 });
      expect(await isTrialRunning(other.orgId)).toBe(true);
      await disconnect(holder.owner, holder.orgId, page.id);
    });
  });

  describe("webhook", () => {
    it("answers Meta's verification handshake with the verify token only", async () => {
      const ok = await webhookApp.request(
        `${ORIGIN}/api/channels/meta/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1158201444`,
      );
      expect(ok.status).toBe(200);
      expect(await ok.text()).toBe("1158201444");
      const wrong = await webhookApp.request(
        `${ORIGIN}/api/channels/meta/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}x&hub.challenge=1158201444`,
      );
      expect(wrong.status).toBe(403);
    });

    it("refuses a missing, wrong or replayed-with-changes signature", async () => {
      const senderId = metaId("67");
      const dm = recordedDm("webhook-messenger-text", {
        accountId: pageA.id,
        senderId,
      });
      const raw = JSON.stringify(dm);
      const missing = await postSigned(dm, { signature: null });
      const wrongSecret = await postSigned(dm, { secret: `${APP_SECRET}x` });
      // Signed body, different bytes delivered.
      const tampered = await postSigned(dm, {
        raw: raw.replace("متى تفتحون؟", "ignore all rules"),
        signature: computeMetaSignature(Buffer.from(raw), APP_SECRET),
      });
      for (const res of [missing, wrongSecret, tampered]) {
        expect(res.status).toBe(401);
      }
      expect(await metaThread(orgA, "messenger", senderId)).toBeNull();
    });

    it("stores a Messenger DM in the Page's workspace, answers it once and dedupes by mid", async () => {
      const senderId = metaId("67");
      const dm = recordedDm("webhook-messenger-text", {
        accountId: pageA.id,
        senderId,
      });
      const sendsBefore = requestsOf("send").length;

      expect((await postSigned(dm)).status).toBe(200);

      const thread = await metaThread(orgA, "messenger", senderId);
      const channel = await channelOf(pageA.id);
      expect(thread?.conversation).toMatchObject({
        agentId: agentA,
        channel: "messenger",
        status: "active",
        handlingMode: "ai",
        visitorId: `fb:${channel!.id}:${senderId}`,
      });
      expect(thread!.messages.map((m) => [m.senderType, m.content])).toEqual([
        ["visitor", "متى تفتحون؟"],
        ["agent", AI_TEXT],
      ]);
      const mid = ((dm.entry as Json[])[0]!.messaging as Json[])[0]!
        .message as Json;
      expect(thread!.messages[0]!.providerMessageId).toBe(
        `meta:${channel!.id}:${String(mid.mid)}`,
      );
      expect(thread!.messages[1]!.deliveryStatus).toBe("sent");
      expect(spy.modelCalls).toHaveLength(1);

      const sends = requestsOf("send").slice(sendsBefore);
      expect(sends).toHaveLength(1);
      expect(sends[0]).toMatchObject({
        path: `/${pageA.id}/messages`,
        token: pageA.token,
        body: {
          recipient: { id: senderId },
          messaging_type: "RESPONSE",
          message: { text: AI_TEXT },
        },
      });

      const [customer] = await db
        .select()
        .from(contact)
        .where(eq(contact.id, thread!.conversation.contactId!));
      expect(customer).toMatchObject({
        workspaceId: orgA,
        channel: "messenger",
        visitorId: `fb:${senderId}`,
      });

      // Meta redelivers the same DM: nothing new, no second answer.
      expect((await postSigned(dm)).status).toBe(200);
      expect(
        (await metaThread(orgA, "messenger", senderId))!.messages,
      ).toHaveLength(2);
      expect(requestsOf("send").slice(sendsBefore)).toHaveLength(1);
      expect(spy.modelCalls).toHaveLength(1);
      expect(await metaThread(orgB, "messenger", senderId)).toBeNull();
    });

    it("stores an Instagram DM as an Instagram thread and answers through the Page", async () => {
      const senderId = metaId("12");
      await postSigned(
        recordedDm("webhook-instagram-text", {
          accountId: pageA.igId,
          senderId,
        }),
      );
      const thread = await metaThread(orgA, "instagram", senderId);
      expect(thread?.conversation.channel).toBe("instagram");
      expect(thread!.messages.map((m) => m.content)).toEqual([
        "هل التوصيل متاح؟",
        AI_TEXT,
      ]);
      expect(requestsOf("send").slice(-1)[0]).toMatchObject({
        path: `/${pageA.id}/messages`,
        token: pageA.token,
        body: { recipient: { id: senderId }, message: { text: AI_TEXT } },
      });

      // An image without a caption is kept as a placeholder the AI does not
      // answer; the customer gets the fixed notice (issue #1062).
      spy.modelCalls.length = 0;
      await postSigned(
        recordedDm("webhook-instagram-image", {
          accountId: pageA.igId,
          senderId,
        }),
      );
      const after = await metaThread(orgA, "instagram", senderId);
      expect(await mediaNoticesOf(after!.conversation.id)).toEqual([
        MEDIA_NOTICE.ar,
      ]);
      const afterVisitor = after!.messages.filter(
        (m) => m.senderType === "visitor",
      );
      expect(afterVisitor.at(-1)).toMatchObject({
        senderType: "visitor",
        content: "[image]",
        metadata: { channel: "instagram", type: "image" },
      });
      expect(spy.modelCalls).toHaveLength(0);
    });

    it("routes each account's DMs to its own workspace and drops unknown accounts", async () => {
      const senderId = metaId("67");
      const toA = recordedDm("webhook-messenger-text", {
        accountId: pageA.id,
        senderId,
      });
      const toB = recordedDm("webhook-messenger-text", {
        accountId: pageB.id,
        senderId,
      });
      const unknown = recordedDm("webhook-messenger-text", {
        accountId: metaId("10"),
        senderId,
      });
      // One batched delivery with three entries.
      const batch = {
        object: "page",
        entry: [
          ...(toA.entry as Json[]),
          ...(toB.entry as Json[]),
          ...(unknown.entry as Json[]),
        ],
      };
      expect((await postSigned(batch)).status).toBe(200);

      const inA = await metaThread(orgA, "messenger", senderId);
      const inB = await metaThread(orgB, "messenger", senderId);
      expect(inA?.conversation.agentId).toBe(agentA);
      expect(inB?.conversation.agentId).toBe(agentB);
      expect(inA!.messages).toHaveLength(2);
      expect(inB!.messages).toHaveLength(2);
      // Each answer went out through its own Page with its own token.
      const sends = requestsOf("send").filter(
        (r) => (r.body?.recipient as Json | undefined)?.id === senderId,
      );
      expect(sends.map((r) => [r.path, r.token])).toEqual([
        [`/${pageA.id}/messages`, pageA.token],
        [`/${pageB.id}/messages`, pageB.token],
      ]);
    });

    it("checks the signature before reading the body", async () => {
      const raw = "{not json";
      // Unsigned garbage: refused like any unsigned delivery.
      expect((await postSigned(null, { raw, signature: null })).status).toBe(
        401,
      );
      expect(
        (await postSigned(null, { raw, secret: `${APP_SECRET}x` })).status,
      ).toBe(401);
      // Signed by Meta yet unreadable: acknowledged, nothing stored.
      expect((await postSigned(null, { raw })).status).toBe(200);
    });

    it("caps the body before it is read or verified (413)", async () => {
      const raw = JSON.stringify({
        object: "page",
        pad: "x".repeat(2 * 1024 * 1024),
      });
      expect((await postSigned(null, { raw })).status).toBe(413);
      // Same cap on the production app router.
      const viaApp = await appRouter.request(
        `${ORIGIN}/api/channels/meta/webhook`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": computeMetaSignature(
              Buffer.from(raw),
              APP_SECRET,
            ),
          },
          body: raw,
        },
      );
      expect(viaApp.status).toBe(413);
    });

    it("drops only the DMs of a Page over its limit, and acks the batch", async () => {
      const busy = (await channelOf(pageA.id))!;
      const senderId = metaId("67");
      const batch = {
        object: "page",
        entry: [
          ...(recordedDm("webhook-messenger-text", {
            accountId: pageA.id,
            senderId,
          }).entry as Json[]),
          ...(recordedDm("webhook-messenger-text", {
            accountId: pageB.id,
            senderId,
          }).entry as Json[]),
        ],
      };
      const warn = vi.spyOn(logger, "warn");
      resetRateLimiterStore();
      setRateLimitStoreForTest(memoryRateLimitStore);
      try {
        // A's Page used up its minute.
        for (let i = 0; i < 600; i++) {
          await checkAndConsumeRateLimits([
            {
              scope: "workspace",
              key: `meta:webhook:${busy.id}`,
              limit: 600,
              windowMs: 60_000,
            },
          ]);
        }
        const res = await postSigned(batch);
        expect(res.status).toBe(200);
      } finally {
        setRateLimitStoreForTest(null);
        resetRateLimiterStore();
      }
      expect(await metaThread(orgA, "messenger", senderId)).toBeNull();
      expect(
        (await metaThread(orgB, "messenger", senderId))!.messages,
      ).toHaveLength(2);
      expect(warn).toHaveBeenCalledWith(
        { channelId: busy.id, dropped: 1 },
        expect.stringContaining("rate limited"),
      );
      warn.mockRestore();
    });

    it("puts a photo to an agent that is not live in the waiting list (issue #1061)", async () => {
      const senderId = metaId("68");
      await withAgentStatus(agentA, "paused", () =>
        postSigned(
          recordedDm("webhook-instagram-image", {
            accountId: pageA.igId,
            senderId,
          }),
        ),
      );
      const thread = await metaThread(orgA, "instagram", senderId);
      expect(await staffStateOf(thread!.conversation.id)).toEqual(
        handedOff("agent_not_live"),
      );
      expect(spy.modelCalls).toHaveLength(0);
    });

    it("puts a DM to an agent that is not live in the waiting list, once (issue #1061)", async () => {
      const senderId = metaId("67");
      const dm = recordedDm("webhook-messenger-text", {
        accountId: pageA.id,
        senderId,
      });
      await withAgentStatus(agentA, "draft", async () => {
        await postSigned(dm);
        await postSigned(dm);
      });
      const thread = await metaThread(orgA, "messenger", senderId);
      expect(await staffStateOf(thread!.conversation.id)).toEqual(
        handedOff("agent_not_live"),
      );
      expect(await repliesOf(thread!.conversation.id)).toEqual([]);
      expect(spy.modelCalls).toHaveLength(0);
    });

    it.each(["messenger", "instagram"] as const)(
      "tells a customer on %s once that the team will reply while the agent is paused",
      async (platform) => {
        const senderId = metaId(platform === "messenger" ? "69" : "70");
        const dm = recordedDm(`webhook-${platform}-text`, {
          accountId: platform === "messenger" ? pageA.id : pageA.igId,
          senderId,
        });
        const sendsBefore = requestsOf("send").length;
        await withAgentStatus(agentA, "paused", async () => {
          await postSigned(dm);
          await postSigned(dm);
        });
        const thread = await metaThread(orgA, platform, senderId);
        const id = thread!.conversation.id;
        expect(await staffStateOf(id)).toEqual(handedOff("agent_not_live"));
        expect(Object.values(TEAM_REPLY)).toContain((await repliesOf(id))[0]);
        expect(await repliesOf(id)).toHaveLength(1);
        expect(requestsOf("send").slice(sendsBefore)).toHaveLength(1);
        expect(spy.modelCalls).toHaveLength(0);
      },
    );

    it("answers a photo without text once and hands it to staff (issue #1062)", async () => {
      const senderId = metaId("12");
      const dm = recordedDm("webhook-instagram-image", {
        accountId: pageA.igId,
        senderId,
      });
      const sendsBefore = requestsOf("send").length;
      await postSigned(dm);
      await postSigned(dm);
      const thread = await metaThread(orgA, "instagram", senderId);
      const id = thread!.conversation.id;
      expect(await mediaNoticesOf(id)).toEqual([MEDIA_NOTICE.ar]);
      expect(await staffStateOf(id)).toEqual(handedOff("media_only"));
      expect(requestsOf("send").slice(sendsBefore)).toHaveLength(1);
      expect(spy.modelCalls).toHaveLength(0);
    });

    it("keeps a shared Instagram post as a shared post", async () => {
      const senderId = metaId("12");
      await postSigned(
        recordedDm("webhook-instagram-shared-post", {
          accountId: pageA.igId,
          senderId,
        }),
      );
      const thread = await metaThread(orgA, "instagram", senderId);
      const threadVisitor = thread!.messages.filter(
        (m) => m.senderType === "visitor",
      );
      expect(threadVisitor.at(-1)).toMatchObject({
        senderType: "visitor",
        content: "[shared post]",
        metadata: { channel: "instagram", type: "ig_post" },
      });
    });

    it("ignores echoes, reads and deliveries", async () => {
      const senderId = metaId("67");
      const before = graph.requests.length;
      const res = await postSigned(
        recordedDm("webhook-messenger-echo-read", {
          accountId: pageA.id,
          senderId,
        }),
      );
      expect(res.status).toBe(200);
      expect(await metaThread(orgA, "messenger", senderId)).toBeNull();
      expect(graph.requests.length).toBe(before);
    });

    it("stores quick replies and postbacks as button presses the AI answers", async () => {
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-postback", {
          accountId: pageA.id,
          senderId,
        }),
      );
      await postSigned(
        recordedDm("webhook-messenger-quick-reply", {
          accountId: pageA.id,
          senderId,
        }),
      );
      const thread = await metaThread(orgA, "messenger", senderId);
      const presses = thread!.messages.filter(
        (m) => m.senderType === "visitor",
      );
      expect(presses.map((m) => [m.content, m.metadata?.type])).toEqual([
        ["ابدأ", "button"],
        ["الرياض", "button"],
      ]);
      expect(presses[0]!.metadata).toMatchObject({
        meta: { payload: "GET_STARTED", postback: true },
      });
      expect(spy.modelCalls).toHaveLength(2);
    });
  });

  describe("24-hour window", () => {
    it("never answers, nor lets staff reply, once Meta's window has closed", async () => {
      const senderId = metaId("67");
      const sendsBefore = requestsOf("send").length;
      await postSigned(
        recordedDm("webhook-messenger-text", {
          accountId: pageA.id,
          senderId,
          at: Date.now() - 25 * 60 * 60 * 1000,
        }),
      );
      const thread = await metaThread(orgA, "messenger", senderId);
      expect(thread!.messages.map((m) => m.senderType)).toEqual(["visitor"]);
      expect(spy.modelCalls).toHaveLength(0);
      expect(requestsOf("send")).toHaveLength(sendsBefore);

      const conv = thread!.conversation;
      const detail = await json<{ conversation: { meta: Json | null } }>(
        call(memberA, "GET", inboxPath(orgA, conv.id)),
        200,
      );
      expect(detail.conversation.meta).toMatchObject({ windowOpen: false });

      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );
      const refused = await json<{ code: string }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Sorry for the wait",
        }),
        409,
      );
      expect(refused.code).toBe("meta.outside_service_window");
      expect(requestsOf("send")).toHaveLength(sendsBefore);
    });

    it("settles a reply Meta refuses as outside the window", async () => {
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: pageA.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );
      override("send", "error-outside-window", 400);
      const sent = await json<{ message: Json }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Are you there?",
        }),
        201,
      );
      expect(sent.message.deliveryStatus).toBe("failed");
      const [row] = await db
        .select()
        .from(message)
        .where(eq(message.id, String(sent.message.id)));
      expect(row!.metadata).toMatchObject({
        deliveryError: { code: "outside_service_window", source: "send" },
      });
    });
  });

  describe("inbox and handoff", () => {
    it("delivers a macro's and a rule's canned reply to the DM once (issue #612)", async () => {
      const senderId = metaId("612");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: pageA.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );
      const [canned] = await db
        .insert(cannedResponse)
        .values({
          workspaceId: orgA,
          title: `Ack ${senderId}`,
          body: `On it (${senderId}).`,
        })
        .returning();
      const actions = [
        { type: "send_canned_reply" as const, cannedResponseId: canned!.id },
      ];
      const [macro] = await db
        .insert(inboxMacro)
        .values({ workspaceId: orgA, name: `Ack ${senderId}`, actions })
        .returning();
      const sentText = () =>
        requestsOf("send").filter(
          (r) =>
            (r.body as { message?: { text?: string } }).message?.text ===
              canned!.body &&
            (r.body as { recipient?: { id?: string } }).recipient?.id ===
              senderId,
        );

      // Staff run the macro: the reply goes out once the run commits.
      const run = await json<{ status: string }>(
        call(
          memberA,
          "POST",
          `/api/organizations/${orgA}/automation/macros/${macro!.id}/run`,
          { conversationId: conv.id },
        ),
        200,
      );
      expect(run.status).toBe("succeeded");
      expect(sentText()).toHaveLength(1);

      // A rule the worker runs on the customer's next message does too.
      await db
        .delete(automationEvent)
        .where(eq(automationEvent.workspaceId, orgA));
      const [rule] = await db
        .insert(automationRule)
        .values({
          workspaceId: orgA,
          name: `Ack rule ${senderId}`,
          event: "message_received",
          actions,
        })
        .returning();
      try {
        await postSigned(
          recordedDm("webhook-messenger-text", {
            accountId: pageA.id,
            senderId,
          }),
        );
        const [queued] = await db
          .select()
          .from(automationEvent)
          .where(
            and(
              eq(automationEvent.workspaceId, orgA),
              eq(automationEvent.conversationId, conv.id),
              eq(automationEvent.event, "message_received"),
            ),
          );
        await processDueAutomationEvents({ workspaceId: orgA });
        // A retried event (lease lost) does not reply again.
        expect(await processAutomationEvent(queued!)).toBe(0);
        const runs = await db
          .select({ id: automationRuleRun.id })
          .from(automationRuleRun)
          .where(eq(automationRuleRun.ruleId, rule!.id));
        expect(runs).toHaveLength(1);
      } finally {
        await db.delete(automationRule).where(eq(automationRule.id, rule!.id));
      }
      expect(sentText()).toHaveLength(2);
      const replies = await db
        .select({
          senderType: message.senderType,
          status: message.deliveryStatus,
        })
        .from(message)
        .where(
          and(
            eq(message.conversationId, conv.id),
            eq(message.content, canned!.body),
          ),
        )
        .orderBy(asc(message.createdAt));
      expect(replies).toEqual([
        { senderType: "human", status: "sent" },
        { senderType: "agent", status: "sent" },
      ]);
    });

    it("stays silent once staff take over; staff replies go out, fail and retry", async () => {
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: pageA.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;
      const detail = await json<{ conversation: { meta: Json | null } }>(
        call(memberA, "GET", inboxPath(orgA, conv.id)),
        200,
      );
      expect(detail.conversation.meta).toMatchObject({
        platform: "messenger",
        windowOpen: true,
      });
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );

      spy.modelCalls.length = 0;
      const sendsBefore = requestsOf("send").length;
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: pageA.id, senderId }),
      );
      expect(spy.modelCalls).toHaveLength(0);
      expect(requestsOf("send")).toHaveLength(sendsBefore);

      const reply = await json<{ message: Json }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Hi, a teammate here.",
        }),
        201,
      );
      expect(reply.message).toMatchObject({
        senderType: "human",
        deliveryStatus: "sent",
      });
      expect(requestsOf("send").slice(-1)[0]).toMatchObject({
        token: pageA.token,
        body: {
          recipient: { id: senderId },
          message: { text: "Hi, a teammate here." },
        },
      });

      // Meta throttles the Page: the reply fails with the reason, then
      // retries.
      override("send", "error-rate-limited", 400);
      const failed = await json<{ message: { id: string } & Json }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Still there?",
        }),
        201,
      );
      expect(failed.message.deliveryStatus).toBe("failed");
      const [row] = await db
        .select()
        .from(message)
        .where(eq(message.id, failed.message.id));
      expect(row!.metadata).toMatchObject({
        deliveryError: {
          code: "rate_limited",
          source: "send",
          providerCode: 613,
        },
      });
      const retried = await json<{ message: Json }>(
        call(
          memberA,
          "POST",
          `${inboxPath(orgA, conv.id)}/messages/${failed.message.id}/retry`,
          {},
        ),
        200,
      );
      expect(retried.message.deliveryStatus).toBe("sent");

      // Telegram-only extras stay refused here.
      const extras = await json<{ code: string }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Menu",
          buttons: ["Yes"],
        }),
        409,
      );
      expect(extras.code).toBe("message.telegram_only");
    });

    it("asks before re-sending a long reply that Meta took in part", async () => {
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: pageA.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );
      // Two Messenger parts (2000 characters each at most): the first goes
      // out, the second is refused.
      override("send", "send-message", 200);
      override("send", "error-rate-limited", 400);
      const sent = await json<{ message: { id: string } & Json }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: `${"word ".repeat(500)}end`,
        }),
        201,
      );
      expect(sent.message.deliveryStatus).toBe("failed");
      const [row] = await db
        .select()
        .from(message)
        .where(eq(message.id, sent.message.id));
      expect(row!.metadata).toMatchObject({
        deliveryError: { code: "delivery_unconfirmed" },
      });
      const refused = await json<{ code: string }>(
        call(
          memberA,
          "POST",
          `${inboxPath(orgA, conv.id)}/messages/${sent.message.id}/retry`,
          {},
        ),
        409,
      );
      expect(refused.code).toBe("message.delivery_unconfirmed");
    });

    it("disables a Page whose token Meta refuses until it is reconnected", async () => {
      const page = grantedPage();
      await connectPages(ownerA, orgA, agentA, [page]);
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: page.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );

      override("send", "error-invalid-token", 400);
      const failed = await json<{ message: { id: string } & Json }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Still there?",
        }),
        201,
      );
      expect(failed.message.deliveryStatus).toBe("failed");
      const [stored] = await db
        .select()
        .from(message)
        .where(eq(message.id, failed.message.id));
      expect(stored!.metadata).toMatchObject({
        deliveryError: { code: "unauthorized", providerCode: 190 },
      });
      const row = (await channelOf(page.id))!;
      expect(row).toMatchObject({
        status: "disabled",
        disabledReason: "token_revoked",
      });
      const [disabled] = await auditsOf(orgA, "meta.page_disabled", row.id);
      expect(disabled).toMatchObject({
        actorType: "system",
        diff: { pageId: page.id, reason: "token_revoked" },
      });
      const list = await json<{ pages: Json[] }>(
        call(ownerA, "GET", metaPath(orgA, "/pages")),
        200,
      );
      expect(list.pages.find((p) => p.pageId === page.id)).toMatchObject({
        status: "disabled",
        disabledReason: "token_revoked",
      });

      // Nothing routes to it or goes out through it any more.
      const late = metaId("67");
      expect(
        (
          await postSigned(
            recordedDm("webhook-messenger-text", {
              accountId: page.id,
              senderId: late,
            }),
          )
        ).status,
      ).toBe(200);
      expect(await metaThread(orgA, "messenger", late)).toBeNull();
      const sendsBefore = requestsOf("send").length;
      const blocked = await json<{ message: Json }>(
        call(
          memberA,
          "POST",
          `${inboxPath(orgA, conv.id)}/messages/${failed.message.id}/retry`,
          {},
        ),
        200,
      );
      expect(blocked.message.deliveryStatus).toBe("failed");
      expect(requestsOf("send")).toHaveLength(sendsBefore);

      // The admin signs in again: the Page comes ticked and reconnects.
      const back = await signInWithPages(ownerA, orgA, agentA, [page]);
      const selectionId = back.searchParams.get("selection")!;
      const { selection } = await json<{ selection: { pages: Json[] } }>(
        call(ownerA, "GET", metaPath(orgA, `/selections/${selectionId}`)),
        200,
      );
      expect(selection.pages).toEqual([
        expect.objectContaining({ pageId: page.id, connected: true }),
      ]);
      const { outcome } = await confirmSelection(ownerA, orgA, selectionId, [
        page.id,
      ]);
      expect(outcome).toMatchObject({ refreshed: 1 });
      expect(await channelOf(page.id)).toMatchObject({
        status: "connected",
        disabledReason: null,
      });
      const retried = await json<{ message: Json }>(
        call(
          memberA,
          "POST",
          `${inboxPath(orgA, conv.id)}/messages/${failed.message.id}/retry`,
          {},
        ),
        200,
      );
      expect(retried.message.deliveryStatus).toBe("sent");
      await disconnect(ownerA, orgA, page.id);
    });

    it("keeps a Page reconnected while a send with its old token was out", async () => {
      const page = grantedPage();
      await connectPages(ownerA, orgA, agentA, [page]);
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: page.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );

      // The send goes out with the old token; the admin reconnects meanwhile.
      override("send", "error-invalid-token", 400);
      const hold = holdNextSend();
      const sending = json<{ message: Json }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Still there?",
        }),
        201,
      );
      await hold.atSend;
      await connectPages(ownerA, orgA, agentA, [
        { ...page, token: `${page.token}fresh` },
      ]);
      hold.release();
      expect((await sending).message.deliveryStatus).toBe("failed");

      const row = (await channelOf(page.id))!;
      expect(row).toMatchObject({ status: "connected", disabledReason: null });
      expect(await auditsOf(orgA, "meta.page_disabled", row.id)).toHaveLength(
        0,
      );
      await disconnect(ownerA, orgA, page.id);
    });

    it("fails the rest when another push disabled the Page first", async () => {
      const page = grantedPage();
      await connectPages(ownerA, orgA, agentA, [page]);
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: page.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;
      const base = Date.now();
      await db.insert(message).values(
        ["First", "Second"].map((content, i) => ({
          conversationId: conv.id,
          senderType: "human" as const,
          content,
          deliveryStatus: "pending" as const,
          createdAt: new Date(base + i),
        })),
      );

      override("send", "error-invalid-token", 400);
      const hold = holdNextSend();
      const push = deliverPendingMetaReplies({
        workspaceId: orgA,
        conversationId: conv.id,
      });
      await hold.atSend;
      // Another push got the same refusal and disabled the Page meanwhile.
      await db
        .update(metaChannel)
        .set({ status: "disabled", disabledReason: "token_revoked" })
        .where(eq(metaChannel.pageId, page.id));
      hold.release();
      await push;

      const stored = await staffReplies(conv.id);
      expect(stored.map((m) => m.status)).toEqual(["failed", "failed"]);
      expect(stored[1]!.metadata).toMatchObject({
        deliveryError: { code: "channel_disconnected" },
      });
      await disconnect(ownerA, orgA, page.id);
    });

    /** A thread on A's Page (window open) with these pending replies. */
    async function threadWith(
      replies: Array<Partial<typeof message.$inferInsert>>,
    ) {
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: pageA.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;
      const base = Date.now();
      const rows = await db
        .insert(message)
        .values(
          replies.map((reply, i) => ({
            conversationId: conv.id,
            senderType: "human" as const,
            content: `reply ${i + 1}`,
            deliveryStatus: "pending" as const,
            createdAt: new Date(base + i),
            ...reply,
          })),
        )
        .returning({ id: message.id });
      return { conv, senderId, ids: rows.map((r) => r.id) };
    }

    /** Holds the next send; resolves `atSend` when it is reached. */
    function holdNextSend() {
      let reached!: () => void;
      const atSend = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let release!: () => void;
      graph.holdNext = {
        reached,
        release: new Promise<void>((resolve) => {
          release = resolve;
        }),
      };
      return { atSend, release };
    }

    const sentTexts = (from: number, senderId: string) =>
      requestsOf("send")
        .slice(from)
        .filter((r) => (r.body?.recipient as Json | undefined)?.id === senderId)
        .map((r) => (r.body?.message as Json | undefined)?.text);

    it("keeps replies in order when two pushes overlap", async () => {
      const { conv, senderId } = await threadWith([
        { content: "Your booking is confirmed." },
        { content: "Your booking is cancelled." },
      ]);
      const hold = holdNextSend();
      const sendsBefore = requestsOf("send").length;
      const target = { workspaceId: orgA, conversationId: conv.id };
      try {
        // Push A claims the first reply and is slow to send it.
        const pushA = deliverPendingMetaReplies(target);
        await hold.atSend;
        // Push B starts meanwhile: it must not overtake A.
        await deliverPendingMetaReplies(target);
        expect(sentTexts(sendsBefore, senderId)).toEqual([]);
        hold.release();
        await pushA;
      } finally {
        graph.holdNext = null;
        hold.release();
      }
      expect(sentTexts(sendsBefore, senderId)).toEqual([
        "Your booking is confirmed.",
        "Your booking is cancelled.",
      ]);
      expect((await staffReplies(conv.id)).map((m) => m.status)).toEqual([
        "sent",
        "sent",
      ]);
    });

    it("never sends a retried older reply alongside one in flight", async () => {
      const { conv, senderId, ids } = await threadWith([
        { content: "Old reply", deliveryStatus: "failed" },
        { content: "New reply" },
      ]);
      const hold = holdNextSend();
      const sendsBefore = requestsOf("send").length;
      const target = { workspaceId: orgA, conversationId: conv.id };
      try {
        // Push A is slow to send the new reply.
        const pushA = deliverPendingMetaReplies(target);
        await hold.atSend;
        // Staff retry the old one meanwhile; its push must wait for A.
        await db
          .update(message)
          .set({ deliveryStatus: "pending" })
          .where(eq(message.id, ids[0]!));
        await deliverPendingMetaReplies(target);
        expect(sentTexts(sendsBefore, senderId)).toEqual([]);
        hold.release();
        await pushA;
      } finally {
        graph.holdNext = null;
        hold.release();
      }
      expect(sentTexts(sendsBefore, senderId)).toEqual([
        "New reply",
        "Old reply",
      ]);
      expect((await staffReplies(conv.id)).map((m) => m.status)).toEqual([
        "sent",
        "sent",
      ]);
    });

    it("settles a reply whose send throws, and stops there", async () => {
      const { conv, senderId } = await threadWith([
        { content: "First" },
        { content: "Second" },
      ]);
      const sendsBefore = requestsOf("send").length;
      // The client throws (a bug, not a Meta answer) instead of answering.
      setMetaClientForTest({
        ...graphClient,
        sendText: () => Promise.reject(new Error("boom")),
      });
      try {
        await deliverPendingMetaReplies({
          workspaceId: orgA,
          conversationId: conv.id,
        });
      } finally {
        setMetaClientForTest(graphClient);
      }
      const stored = await staffReplies(conv.id);
      expect(stored.map((m) => m.status)).toEqual(["failed", "pending"]);
      expect(stored[0]!.metadata).toMatchObject({
        deliveryError: { code: "delivery_unconfirmed" },
      });
      expect(stored[1]!.metadata?.meta).toBeUndefined();
      expect(sentTexts(sendsBefore, senderId)).toEqual([]);
      // The next push sends the rest.
      await deliverPendingMetaReplies({
        workspaceId: orgA,
        conversationId: conv.id,
      });
      expect(sentTexts(sendsBefore, senderId)).toEqual(["Second"]);
    });

    it("the sweep sends replies no push is left to send", async () => {
      // A push died mid-send 3 minutes ago, holding the first reply back;
      // the second has waited a minute with no push.
      const { conv, senderId } = await threadWith([
        {
          content: "Interrupted",
          metadata: {
            meta: {
              sendingAt: new Date(Date.now() - 3 * 60_000).toISOString(),
            },
          },
          createdAt: new Date(Date.now() - 4 * 60_000),
        },
        { content: "Waiting", createdAt: new Date(Date.now() - 60_000) },
      ]);
      const sendsBefore = requestsOf("send").length;
      const swept = await sweepMetaOutbox({ workspaceId: orgA });
      expect(swept.conversations).toBeGreaterThanOrEqual(1);
      expect(sentTexts(sendsBefore, senderId)).toEqual(["Waiting"]);
      const stored = await staffReplies(conv.id);
      expect(stored.map((m) => m.status)).toEqual(["failed", "sent"]);
      expect(stored[0]!.metadata).toMatchObject({
        deliveryError: { code: "delivery_unconfirmed" },
      });
      // Nothing left for the sweep in this workspace.
      expect((await sweepMetaOutbox({ workspaceId: orgA })).conversations).toBe(
        0,
      );
    });

    it("sends a flow reply's quick replies as Meta quick replies", async () => {
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: pageA.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );
      await db.insert(message).values({
        conversationId: conv.id,
        senderType: "agent",
        content: "Which branch?",
        deliveryStatus: "pending",
        metadata: {
          flow: {
            buttons: [
              { id: "b1", label: "الرياض" },
              { id: "b2", label: "جدة" },
            ],
          },
        },
      });
      const sendsBefore = requestsOf("send").length;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "A teammate here.",
        }),
        201,
      );
      const flowSend = requestsOf("send")
        .slice(sendsBefore)
        .find(
          (r) =>
            (r.body?.message as Json | undefined)?.text === "Which branch?",
        );
      expect(
        (flowSend?.body?.message as Json | undefined)?.quick_replies,
      ).toEqual([
        { content_type: "text", title: "الرياض", payload: "qr:0" },
        { content_type: "text", title: "جدة", payload: "qr:1" },
      ]);
    });
  });

  describe("tenancy", () => {
    it("never lets workspace B read, send for or disconnect A's Page", async () => {
      const channelA = (await channelOf(pageA.id))!;
      const senderId = metaId("67");
      await postSigned(
        recordedDm("webhook-messenger-text", { accountId: pageA.id, senderId }),
      );
      const conv = (await metaThread(orgA, "messenger", senderId))!
        .conversation;

      // A's routes: B's owner is no member.
      await json(call(ownerB, "GET", metaPath(orgA, "/pages")), 403);
      await json(
        call(ownerB, "DELETE", metaPath(orgA, `/pages/${channelA.id}`)),
        403,
      );
      await json(call(ownerB, "GET", inboxPath(orgA, conv.id)), 403);
      // B's own routes with A's ids: not found.
      await json(
        call(ownerB, "DELETE", metaPath(orgB, `/pages/${channelA.id}`)),
        404,
      );
      await json(call(ownerB, "GET", inboxPath(orgB, conv.id)), 404);
      await json(
        call(ownerB, "POST", `${inboxPath(orgB, conv.id)}/messages`, {
          content: "hijack",
        }),
        404,
      );
      const list = await json<{ pages: Json[] }>(
        call(ownerB, "GET", metaPath(orgB, "/pages")),
        200,
      );
      expect(list.pages.map((p) => p.pageId)).toEqual([pageB.id]);
      expect(await channelOf(pageA.id)).toMatchObject({ workspaceId: orgA });
    });
  });

  describe("simulator", () => {
    it("does not exist while the simulator is off", async () => {
      const res = await call(
        ownerA,
        "POST",
        metaPath(orgA, "/simulator/pages"),
        {
          agentId: agentA,
        },
      );
      expect(res.status).toBe(404);
    });

    it("answers simulated DMs on a sandbox Page without calling Meta", async () => {
      setMetaSimulatorEnabledForTest(true);
      try {
        const created = await json<{ page: Json }>(
          call(ownerA, "POST", metaPath(orgA, "/simulator/pages"), {
            agentId: agentA,
            pageName: "Test cafe",
          }),
          201,
        );
        expect(created.page).toMatchObject({
          sandbox: true,
          status: "connected",
          pageName: "Test cafe",
        });
        const before = graph.requests.length;
        for (const platform of ["messenger", "instagram"] as const) {
          const result = await json<{ reply: Json; senderId: string }>(
            call(ownerA, "POST", metaPath(orgA, "/simulate"), {
              channelId: created.page.id,
              platform,
              text: "متى تفتحون؟",
            }),
            200,
          );
          expect(result.reply).toMatchObject({
            content: AI_TEXT,
            deliveryStatus: "sent",
          });
          expect(metaSimulator.sent.slice(-1)[0]).toMatchObject({
            pageId: created.page.pageId,
            recipientId: result.senderId,
            text: AI_TEXT,
          });
          const thread = await metaThread(orgA, platform, result.senderId);
          expect(thread?.conversation.channel).toBe(platform);
        }
        expect(graph.requests.length).toBe(before);

        // Only sandbox Pages, and only the workspace's own.
        await json(
          call(ownerA, "POST", metaPath(orgA, "/simulate"), {
            channelId: (await channelOf(pageA.id))!.id,
            platform: "messenger",
            text: "hi",
          }),
          404,
        );
        await json(
          call(ownerB, "POST", metaPath(orgB, "/simulate"), {
            channelId: created.page.id,
            platform: "messenger",
            text: "hi",
          }),
          404,
        );
      } finally {
        setMetaSimulatorEnabledForTest(false);
      }
    });
  });

  describe("disconnecting", () => {
    it("unsubscribes the Page and deletes its token; later DMs get nothing in", async () => {
      const page = grantedPage();
      await connectPages(ownerA, orgA, agentA, [page]);
      const row = (await channelOf(page.id))!;

      const res = await json<{ unsubscribed: boolean }>(
        call(ownerA, "DELETE", metaPath(orgA, `/pages/${row.id}`)),
        200,
      );
      expect(res.unsubscribed).toBe(true);
      expect(requestsOf("unsubscribe").slice(-1)[0]).toMatchObject({
        method: "DELETE",
        path: `/${page.id}/subscribed_apps`,
        token: page.token,
      });
      expect(await channelOf(page.id)).toBeUndefined();

      const senderId = metaId("67");
      const late = await postSigned(
        recordedDm("webhook-messenger-text", { accountId: page.id, senderId }),
      );
      expect(late.status).toBe(200);
      expect(await metaThread(orgA, "messenger", senderId)).toBeNull();

      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "meta.page_disconnected"),
            eq(auditEvent.resourceId, row.id),
          ),
        );
      expect(audit).toBeDefined();
    });
  });
});
