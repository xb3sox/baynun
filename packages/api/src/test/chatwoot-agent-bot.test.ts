/**
 * Issue #525: Chatwoot Agent Bot bridge. Chatwoot posts the recorded bot
 * webhook fixtures in `fixtures/chatwoot-bot/` to the public receiver; the
 * agent answers through the REAL model gateway against a mock language model
 * and replies / hands off through a fake Chatwoot HTTP client (no network).
 * Connections are managed through the staff API with real sessions, against
 * Postgres.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { Hono } from "hono";
import { createHmac } from "node:crypto";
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
import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  chatwootBotConnection,
  conversation,
  message,
  organization,
  user,
  webhookDelivery,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  createChatwootBotRouter,
  createChatwootBotWebhookRouter,
  redactChatwootBotToken,
} from "../modules/escalation/chatwoot-bot/router";
import { onError } from "../utils/on-error";
import {
  handedOff,
  MEDIA_NOTICE,
  mediaNoticesOf,
  repliesOf,
  staffStateOf,
  TEAM_REPLY,
  withAgentStatus,
} from "./staff-alerts";

import type {
  ChatwootHttpRequest,
  ChatwootHttpResponse,
} from "../modules/escalation/chatwoot-bot/client";

const spy = vi.hoisted(() => ({
  /** Text chunks the mock model streams for the next turn. */
  chunks: [] as string[],
  modelCalls: 0,
}));

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () =>
      actual.createVercelModelGateway(
        () =>
          new MockLanguageModelV4({
            doStream: async () => {
              spy.modelCalls += 1;
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "text-start" as const, id: "t1" },
                    ...spy.chunks.map((delta) => ({
                      type: "text-delta" as const,
                      id: "t1",
                      delta,
                    })),
                    { type: "text-end" as const, id: "t1" },
                    {
                      type: "finish",
                      finishReason: { unified: "stop", raw: undefined },
                      usage: {
                        inputTokens: {
                          total: 10,
                          noCache: 10,
                          cacheRead: undefined,
                          cacheWrite: undefined,
                        },
                        outputTokens: {
                          total: 5,
                          text: 5,
                          reasoning: undefined,
                        },
                      },
                    },
                  ],
                }),
              };
            },
          }),
      ),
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
          content: "We deliver to Jeddah in 2 days. Refunds need a teammate.",
          sourceId: "src-fake",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const CHATWOOT_URL = "https://chatwoot.example.com";
const BOT_TOKEN = `bot-token-${RUN_ID}-abcdefghijkl`;
const WEBHOOK_SECRET = `whsec-${RUN_ID}-0123456789abcdef`;
const AI_TEXT = "Yes, we deliver to Jeddah in 2 days.";
const userIds: string[] = [];
const orgIds: string[] = [];

type Fixture = Record<string, unknown> & {
  conversation?: Record<string, unknown>;
};

function fixture(name: string): Fixture {
  return JSON.parse(
    readFileSync(
      new URL(`./fixtures/chatwoot-bot/${name}.json`, import.meta.url),
      "utf8",
    ),
  ) as Fixture;
}

/** The incoming fixture as another message of the same Chatwoot thread. */
function incoming(input: {
  id: number;
  content: string;
  conversationId?: number;
  status?: string;
}): Fixture {
  const body = fixture("message-created-incoming");
  body.id = input.id;
  body.content = input.content;
  body.conversation = {
    ...body.conversation,
    id: input.conversationId ?? 12,
    status: input.status ?? "pending",
  };
  return body;
}

// ---------------------------------------------------------------------------
// Fake Chatwoot HTTP client
// ---------------------------------------------------------------------------

const http = {
  requests: [] as ChatwootHttpRequest[],
  nextMessageId: 900,
  failNextSend: false,
};

async function fakeChatwoot(
  request: ChatwootHttpRequest,
): Promise<ChatwootHttpResponse> {
  http.requests.push(request);
  if (request.url.endsWith("/toggle_status")) {
    return {
      status: 200,
      body: JSON.stringify(fixture("api-toggle-status")),
    };
  }
  if (http.failNextSend) {
    http.failNextSend = false;
    return { status: 500, body: "" };
  }
  const reply = fixture("api-message-created");
  reply.id = http.nextMessageId++;
  reply.content = (JSON.parse(request.body) as { content: string }).content;
  return { status: 200, body: JSON.stringify(reply) };
}

const pendingTurns: Promise<void>[] = [];
const testApp = new Hono<{ Variables: { locale: string } }>()
  .basePath("/api")
  .route(
    "/channels/chatwoot",
    createChatwootBotWebhookRouter({
      schedule: (task) => pendingTurns.push(task()),
      http: fakeChatwoot,
    }),
  )
  .route("/organizations/:id/channels/chatwoot", createChatwootBotRouter())
  .onError(onError);

async function flushTurns() {
  while (pendingTurns.length > 0) {
    await Promise.all(pendingTurns.splice(0));
  }
}

function sign(secret: string, timestamp: string, rawBody: string): string {
  return `sha256=${createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex")}`;
}

async function deliver(
  token: string,
  body: Fixture,
  options: {
    secret?: string | null;
    timestamp?: number;
    deliveryId?: string;
    signature?: string;
  } = {},
) {
  const rawBody = JSON.stringify(body);
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const secret = options.secret === undefined ? WEBHOOK_SECRET : options.secret;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-chatwoot-delivery": options.deliveryId ?? crypto.randomUUID(),
  };
  if (secret !== null) {
    headers["x-chatwoot-timestamp"] = timestamp;
    headers["x-chatwoot-signature"] =
      options.signature ?? sign(secret, timestamp, rawBody);
  }
  const res = await testApp.request(
    `${ORIGIN}/api/channels/chatwoot/bot/${token}`,
    { method: "POST", headers, body: rawBody },
  );
  await flushTurns();
  return res;
}

// ---------------------------------------------------------------------------
// Sessions and workspaces
// ---------------------------------------------------------------------------

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `cwb-${label}-${RUN_ID}@example.com`;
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
    testApp.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie: actor.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }),
  );
}

async function json<T = Record<string, unknown>>(
  res: Response | Promise<Response>,
  status: number,
): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect({ status: r.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const res = await appRouter.request(
    `${ORIGIN}/api/auth/organization/create`,
    {
      method: "POST",
      headers: {
        cookie: owner.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: slug, slug }),
    },
  );
  const { id } = await json<{ id: string }>(res, 200);
  orgIds.push(id);
  return id;
}

async function createAgent(workspaceId: string, slug: string) {
  const [created] = await db
    .insert(agent)
    .values({ workspaceId, name: slug, slug, status: "active" })
    .returning();
  return created!.id;
}

const botsPath = (orgId: string) =>
  `/api/organizations/${orgId}/channels/chatwoot/bots`;

interface BotResponse {
  bot: {
    id: string;
    status: string;
    baseUrl: string;
    chatwootAccountId: string;
    hasWebhookSecret: boolean;
  };
  webhookToken: string;
}

async function chatwootConversation(connectionId: string, cwId = 12) {
  const [row] = await db
    .select()
    .from(conversation)
    .where(eq(conversation.visitorId, `cw:${connectionId}:${cwId}`));
  return row;
}

async function messagesOf(conversationId: string) {
  return db
    .select()
    .from(message)
    .where(eq(message.conversationId, conversationId))
    .orderBy(asc(message.createdAt), asc(message.id));
}

function sends() {
  return http.requests.filter((r) => r.url.endsWith("/messages"));
}

function toggles() {
  return http.requests.filter((r) => r.url.endsWith("/toggle_status"));
}

let owner: Actor;
let member: Actor;
let outsider: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let bot: BotResponse["bot"];
let token: string;

describe("Issue #525: Chatwoot Agent Bot bridge", () => {
  beforeAll(async () => {
    [owner, member, outsider] = await Promise.all([
      signIn("owner"),
      signIn("member"),
      signIn("outsider"),
    ]);
    orgA = await createOrg(owner, `cwb-a-${RUN_ID}`);
    orgB = await createOrg(outsider, `cwb-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: member.id, organizationId: orgA, role: "member" },
    });
    agentA = await createAgent(orgA, "cwb-a");

    const created = await json<BotResponse>(
      call(owner, "POST", botsPath(orgA), {
        agentId: agentA,
        baseUrl: `${CHATWOOT_URL}/`,
        chatwootAccountId: "1",
        accessToken: BOT_TOKEN,
        webhookSecret: WEBHOOK_SECRET,
      }),
      201,
    );
    bot = created.bot;
    token = created.webhookToken;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  beforeEach(() => {
    spy.chunks = [AI_TEXT];
    spy.modelCalls = 0;
    http.requests.length = 0;
    http.failNextSend = false;
  });

  it("stores credentials encrypted and only admins manage bots", async () => {
    expect(bot).toMatchObject({
      status: "connected",
      baseUrl: CHATWOOT_URL,
      chatwootAccountId: "1",
      hasWebhookSecret: true,
    });
    const [row] = await db
      .select()
      .from(chatwootBotConnection)
      .where(eq(chatwootBotConnection.id, bot.id));
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(BOT_TOKEN);
    expect(stored).not.toContain(WEBHOOK_SECRET);
    expect(stored).not.toContain(token);
    expect(row!.accessTokenEncrypted).toMatch(/^v1:/);

    await json(call(member, "GET", botsPath(orgA)), 403);
    await json(
      call(member, "POST", botsPath(orgA), {
        agentId: agentA,
        baseUrl: "https://other.example.com",
        chatwootAccountId: "2",
        accessToken: BOT_TOKEN,
      }),
      403,
    );
    const list = await json<{ bots: unknown[] }>(
      call(owner, "GET", botsPath(orgA)),
      200,
    );
    expect(list.bots).toHaveLength(1);
    const listed = JSON.stringify(list);
    expect(listed).not.toContain(BOT_TOKEN);
    expect(listed).not.toContain(WEBHOOK_SECRET);
    expect(listed).not.toContain(token);
  });

  it("refuses private or non-https Chatwoot URLs and foreign agents", async () => {
    const statuses: number[] = [];
    for (const baseUrl of [
      "http://chatwoot.example.com",
      "https://localhost",
      "https://10.0.0.5",
      "https://user:pass@chatwoot.example.com",
    ]) {
      const res = await call(owner, "POST", botsPath(orgA), {
        agentId: agentA,
        baseUrl,
        chatwootAccountId: "3",
        accessToken: BOT_TOKEN,
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([400, 400, 400, 400]);
    const agentB = await createAgent(orgB, "cwb-b");
    const foreign = await call(owner, "POST", botsPath(orgA), {
      agentId: agentB,
      baseUrl: CHATWOOT_URL,
      chatwootAccountId: "4",
      accessToken: BOT_TOKEN,
    });
    expect(foreign.status).toBe(404);
    const list = await json<{ bots: unknown[] }>(
      call(owner, "GET", botsPath(orgA)),
      200,
    );
    expect(list.bots).toHaveLength(1);
  });

  it("is mounted on the app and keeps the token out of request logs", async () => {
    const res = await appRouter.request(
      `${ORIGIN}/api/channels/chatwoot/bot/unknown-token-0123456789abcdef`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(fixture("message-created-incoming")),
      },
    );
    expect(res.status).toBe(404);
    expect(
      redactChatwootBotToken(
        `--> POST /api/channels/chatwoot/bot/${token} 200`,
      ),
    ).toBe("--> POST /api/channels/chatwoot/bot/[REDACTED] 200");
  });

  it("rejects unknown tokens, bad signatures and stale timestamps", async () => {
    const body = incoming({ id: 400, content: "Hello" });
    expect((await deliver("unknown-token-0123456789abcdef", body)).status).toBe(
      404,
    );
    expect((await deliver(token, body, { secret: null })).status).toBe(401);
    expect(
      (await deliver(token, body, { secret: "not-the-secret-0123456789" }))
        .status,
    ).toBe(401);
    expect(
      (
        await deliver(token, body, {
          timestamp: Math.floor(Date.now() / 1000) - 3600,
        })
      ).status,
    ).toBe(401);
    expect(spy.modelCalls).toBe(0);
    expect(await chatwootConversation(bot.id, 12)).toBeUndefined();
  });

  it("answers an incoming Chatwoot message through the bot", async () => {
    const res = await json<{ stored: boolean }>(
      deliver(token, fixture("message-created-incoming"), {
        deliveryId: `d-501-${RUN_ID}`,
      }),
      200,
    );
    expect(res.stored).toBe(true);
    expect(spy.modelCalls).toBe(1);

    const conv = await chatwootConversation(bot.id);
    expect(conv).toMatchObject({
      workspaceId: orgA,
      agentId: agentA,
      channel: "chatwoot",
      status: "active",
    });

    expect(sends()).toHaveLength(1);
    const [send] = sends();
    expect(send).toMatchObject({
      method: "POST",
      url: `${CHATWOOT_URL}/api/v1/accounts/1/conversations/12/messages`,
      headers: { api_access_token: BOT_TOKEN },
    });
    expect(JSON.parse(send!.body)).toEqual({
      content: AI_TEXT,
      message_type: "outgoing",
      private: false,
    });

    const msgs = await messagesOf(conv!.id);
    expect(msgs.map((m) => [m.senderType, m.content])).toEqual([
      ["visitor", "Do you deliver to Jeddah?"],
      ["agent", AI_TEXT],
    ]);
    expect(msgs[0]!.providerMessageId).toBe(`chatwoot:${bot.id}:501`);
    expect(msgs[1]).toMatchObject({
      deliveryStatus: "sent",
      providerMessageId: `chatwoot:${bot.id}:900`,
    });

    const [delivery] = await db
      .select()
      .from(webhookDelivery)
      .where(
        and(
          eq(webhookDelivery.workspaceId, orgA),
          eq(webhookDelivery.deliveryId, `d-501-${RUN_ID}`),
        ),
      );
    expect(delivery).toMatchObject({ provider: "chatwoot_bot" });
  });

  it("is idempotent on the delivery id and the Chatwoot message id", async () => {
    const replay = await json<{ deduplicated?: boolean }>(
      deliver(token, fixture("message-created-incoming"), {
        deliveryId: `d-501-${RUN_ID}`,
      }),
      200,
    );
    expect(replay.deduplicated).toBe(true);
    // Same message under a new delivery id (e.g. a manual resend).
    const resent = await json<{ stored: boolean }>(
      deliver(token, fixture("message-created-incoming")),
      200,
    );
    expect(resent.stored).toBe(false);
    expect(spy.modelCalls).toBe(0);
    expect(sends()).toHaveLength(0);
  });

  it("ignores the bot's own messages and private notes", async () => {
    const conv = await chatwootConversation(bot.id);
    const before = await messagesOf(conv!.id);
    for (const name of [
      "message-created-outgoing-bot",
      "message-created-private-note",
    ]) {
      await json(deliver(token, fixture(name)), 200);
    }
    expect(await messagesOf(conv!.id)).toHaveLength(before.length);
    expect(spy.modelCalls).toBe(0);
    expect(http.requests).toHaveLength(0);
  });

  it("hands off to a person in Chatwoot when the agent escalates", async () => {
    spy.chunks = [
      "A teammate will take over.\n",
      "[[ESCALATE:CUSTOMER_REQUEST]]",
    ];
    await json(
      deliver(token, incoming({ id: 503, content: "I want a refund, please" })),
      200,
    );
    expect(spy.modelCalls).toBe(1);
    expect(sends()).toHaveLength(1);
    expect(JSON.parse(sends()[0]!.body)).toMatchObject({
      content: "A teammate will take over.",
    });
    expect(toggles()).toHaveLength(1);
    expect(toggles()[0]).toMatchObject({
      url: `${CHATWOOT_URL}/api/v1/accounts/1/conversations/12/toggle_status`,
      headers: { api_access_token: BOT_TOKEN },
    });
    expect(JSON.parse(toggles()[0]!.body)).toEqual({ status: "open" });

    const conv = await chatwootConversation(bot.id);
    expect(conv).toMatchObject({ status: "escalated", handlingMode: "human" });

    // The person replies in Chatwoot: mirrored as a human message, no AI.
    await json(deliver(token, fixture("message-created-outgoing-agent")), 200);
    // The customer answers while the person owns the conversation.
    await json(
      deliver(
        token,
        incoming({ id: 506, content: "Thanks Omar", status: "open" }),
      ),
      200,
    );
    expect(spy.modelCalls).toBe(1);
    expect(sends()).toHaveLength(1);
    const msgs = await messagesOf(conv!.id);
    expect(
      msgs
        .filter((m) => m.senderType !== "system")
        .slice(-2)
        .map((m) => [m.senderType, m.content]),
    ).toEqual([
      ["human", "Hi Sara, this is Omar. I can help with the refund."],
      ["visitor", "Thanks Omar"],
    ]);
  });

  it("opens a message to an agent that is not live for the Chatwoot agents, once (issue #1061)", async () => {
    await withAgentStatus(agentA, "paused", async () => {
      for (const [id, status] of [
        [1061, "pending"],
        [1062, "open"],
      ] as const) {
        await json(
          deliver(
            token,
            incoming({ id, content: "Hi", conversationId: 61, status }),
          ),
          200,
        );
      }
    });
    const conv = await chatwootConversation(bot.id, 61);
    expect(await staffStateOf(conv!.id)).toEqual(
      handedOff("agent_not_live", "escalated"),
    );
    // The customer is told once that the team will reply.
    expect(await repliesOf(conv!.id)).toEqual([TEAM_REPLY.en]);
    expect(sends()).toHaveLength(1);
    expect(toggles()).toHaveLength(1);
    expect(spy.modelCalls).toBe(0);
  });

  it("answers a photo without text once and opens it for the Chatwoot agents (issue #1062)", async () => {
    const photo = {
      ...incoming({ id: 1063, content: "", conversationId: 62 }),
      attachments: [{ file_type: "image" }],
    };
    await json(deliver(token, photo), 200);
    await json(deliver(token, photo), 200);
    const conv = await chatwootConversation(bot.id, 62);
    expect(await mediaNoticesOf(conv!.id)).toEqual([MEDIA_NOTICE.ar]);
    expect(await staffStateOf(conv!.id)).toEqual(
      handedOff("media_only", "escalated"),
    );
    expect(sends()).toHaveLength(1);
    expect(toggles()).toHaveLength(1);
    expect(spy.modelCalls).toBe(0);
  });

  it.each(["paused", "draft"] as const)(
    "opens a photo without text to a %s agent for the Chatwoot agents, once (issue #1061)",
    async (agentStatus) => {
      const conversationId = agentStatus === "paused" ? 63 : 64;
      const photo = {
        ...incoming({ id: 2000 + conversationId, content: "", conversationId }),
        attachments: [{ file_type: "image" }],
      };
      await withAgentStatus(agentA, agentStatus, async () => {
        await json(deliver(token, photo), 200);
        await json(deliver(token, photo), 200);
      });
      const conv = await chatwootConversation(bot.id, conversationId);
      expect(await staffStateOf(conv!.id)).toEqual(
        handedOff("agent_not_live", "escalated"),
      );
      expect(toggles()).toHaveLength(1);
      expect(spy.modelCalls).toBe(0);
    },
  );

  it("hands back to the AI when Chatwoot resolves the conversation", async () => {
    await json(deliver(token, fixture("conversation-resolved")), 200);
    const conv = await chatwootConversation(bot.id);
    expect(conv).toMatchObject({ status: "closed", handlingMode: "ai" });

    // Chatwoot reopens a resolved conversation as `pending` for its bot.
    await json(
      deliver(token, incoming({ id: 507, content: "One more question" })),
      200,
    );
    expect(spy.modelCalls).toBe(1);
    expect(sends()).toHaveLength(1);
    expect(await chatwootConversation(bot.id)).toMatchObject({
      status: "active",
    });
  });

  it("follows Chatwoot when a person takes or returns the conversation", async () => {
    await json(deliver(token, fixture("conversation-opened")), 200);
    expect(await chatwootConversation(bot.id)).toMatchObject({
      status: "escalated",
    });
    // Set back to `pending` in Chatwoot: the bot answers again.
    await json(
      deliver(token, incoming({ id: 508, content: "Are you there?" })),
      200,
    );
    expect(spy.modelCalls).toBe(1);
    expect(await chatwootConversation(bot.id)).toMatchObject({
      status: "active",
    });
  });

  it("keeps takeovers and staff replies in Chatwoot", async () => {
    const conv = await chatwootConversation(bot.id);
    expect(conv).toMatchObject({ status: "active" });
    const before = await messagesOf(conv!.id);
    const inbox = `/api/organizations/${orgA}/inbox/conversations/${conv!.id}`;
    const inboxCall = (path: string, body: unknown) =>
      appRouter.request(`${ORIGIN}${inbox}${path}`, {
        method: "POST",
        headers: {
          cookie: member.cookie,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

    const takeover = await json<{ code: string }>(
      inboxCall("/takeover", {}),
      409,
    );
    expect(takeover.code).toBe("conversation.chatwoot_managed");
    expect(await chatwootConversation(bot.id)).toMatchObject({
      status: "active",
      handlingMode: "ai",
    });

    // Even a human-handled one: the reply would never reach the customer.
    await db
      .update(conversation)
      .set({ status: "human_handling", handlingMode: "human" })
      .where(eq(conversation.id, conv!.id));
    try {
      const reply = await json<{ code: string }>(
        inboxCall("/messages", { content: "Hello from the inbox" }),
        409,
      );
      expect(reply.code).toBe("conversation.chatwoot_managed");
    } finally {
      await db
        .update(conversation)
        .set({ status: "active", handlingMode: "ai" })
        .where(eq(conversation.id, conv!.id));
    }
    expect(await messagesOf(conv!.id)).toHaveLength(before.length);
    expect(http.requests).toHaveLength(0);
  });

  it("records a failed send without retrying it", async () => {
    http.failNextSend = true;
    await json(
      deliver(
        token,
        incoming({ id: 601, content: "Hello?", conversationId: 13 }),
      ),
      200,
    );
    const conv = await chatwootConversation(bot.id, 13);
    const reply = (await messagesOf(conv!.id)).find(
      (m) => m.senderType === "agent",
    );
    expect(reply).toMatchObject({ deliveryStatus: "failed" });
    expect(sends()).toHaveLength(1);
  });

  it("ignores events of another Chatwoot account", async () => {
    const body = incoming({ id: 701, content: "Hi", conversationId: 14 });
    body.account = { id: 99, name: "Other" };
    const res = await json<{ ignored?: string }>(deliver(token, body), 200);
    expect(res.ignored).toBe("account_mismatch");
    expect(await chatwootConversation(bot.id, 14)).toBeUndefined();
  });

  it("refuses traffic for a disabled bot and audits the change", async () => {
    await json(
      call(owner, "PATCH", `${botsPath(orgA)}/${bot.id}`, {
        status: "disabled",
      }),
      200,
    );
    // Another workspace cannot touch it.
    await json(
      call(outsider, "PATCH", `${botsPath(orgB)}/${bot.id}`, {
        status: "connected",
      }),
      404,
    );
    const res = await deliver(
      token,
      incoming({ id: 801, content: "Hi", conversationId: 15 }),
    );
    expect(res.status).toBe(403);
    expect(await chatwootConversation(bot.id, 15)).toBeUndefined();

    const audits = await db
      .select({ action: auditEvent.action })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.resourceId, bot.id),
        ),
      );
    expect(audits.map((a) => a.action).sort()).toEqual([
      "chatwoot_bot.created",
      "chatwoot_bot.disabled",
    ]);
  });

  it("recovers a bot: new webhook URL, access token and webhook secret", async () => {
    const path = `${botsPath(orgA)}/${bot.id}`;
    const NEW_ACCESS_TOKEN = `bot-token-new-${RUN_ID}-abcdefghijkl`;
    const NEW_SECRET = `whsec-new-${RUN_ID}-0123456789abcdef`;

    // A lost webhook URL: a new one replaces it, the old one stops working.
    const rotated = await json<BotResponse>(
      call(owner, "PATCH", path, { regenerateWebhookToken: true }),
      200,
    );
    expect(rotated.webhookToken).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(rotated.webhookToken).not.toBe(token);
    const newToken = rotated.webhookToken;

    // A mistyped token and an unsupported secret: replace one, remove the other.
    const fixed = await json<BotResponse>(
      call(owner, "PATCH", path, {
        status: "connected",
        accessToken: NEW_ACCESS_TOKEN,
        webhookSecret: null,
      }),
      200,
    );
    expect(fixed.bot).toMatchObject({
      status: "connected",
      hasWebhookSecret: false,
    });
    expect(fixed).not.toHaveProperty("webhookToken");

    const body = incoming({ id: 1901, content: "Hi", conversationId: 16 });
    expect((await deliver(token, body, { secret: null })).status).toBe(404);
    await json(deliver(newToken, body, { secret: null }), 200);
    expect(sends()).toHaveLength(1);
    expect(sends()[0]!.headers).toMatchObject({
      api_access_token: NEW_ACCESS_TOKEN,
    });

    // A new secret: unsigned events are refused again.
    const signed = await json<BotResponse>(
      call(owner, "PATCH", path, { webhookSecret: NEW_SECRET }),
      200,
    );
    expect(signed.bot.hasWebhookSecret).toBe(true);
    const next = incoming({
      id: 1902,
      content: "Still there?",
      conversationId: 16,
    });
    expect((await deliver(newToken, next, { secret: null })).status).toBe(401);
    await json(deliver(newToken, next, { secret: NEW_SECRET }), 200);

    // Only admins, and nothing secret in the audit trail.
    await json(call(member, "PATCH", path, { webhookSecret: null }), 403);
    const audits = await db
      .select({ action: auditEvent.action, diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.resourceId, bot.id),
          eq(auditEvent.action, "chatwoot_bot.updated"),
        ),
      );
    expect(audits).toHaveLength(3);
    expect(audits.map((a) => a.diff)).toContainEqual(
      expect.objectContaining({
        accessTokenRotated: true,
        webhookSecretRemoved: true,
      }),
    );
    const trail = JSON.stringify(audits);
    for (const secret of [NEW_ACCESS_TOKEN, NEW_SECRET, newToken]) {
      expect(trail).not.toContain(secret);
    }
  });
});
