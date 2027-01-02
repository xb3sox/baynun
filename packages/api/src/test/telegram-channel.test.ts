import { Hono } from "hono";
/**
 * Issue #522: Telegram channel. Real HTTP through Hono with Better Auth
 * sessions; the bot API is the real plain-fetch client over a fake `fetch`
 * that answers with recorded Bot API responses (fixtures/telegram), and the
 * webhook receives recorded updates. Any real call to api.telegram.org fails
 * the test. Model gateway and retrieval are mocked (no AI calls); AI turns
 * run through an injected scheduler so the tests can await them.
 */
import { createHash } from "node:crypto";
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
  appointmentRequest,
  auditEvent,
  automationEvent,
  automationRule,
  automationRuleRun,
  cannedResponse,
  contact,
  conversation,
  inboxMacro,
  message,
  organization,
  outboxEvent,
  telegramChannel,
  user,
  webhookEndpoint,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { requestBodyLimit } from "../modules/abuse/body-limit";
import {
  createFetchTelegramClient,
  setTelegramClientForTest,
} from "../modules/channels/telegram/client";
import {
  deliverPendingTelegramReplies,
  sweepTelegramOutbox,
} from "../modules/channels/telegram/outbound";
import { createTelegramWebhookRouter } from "../modules/channels/telegram/router";
import { recordVisitorMessage } from "../modules/escalation/handoff";
import {
  processAutomationEvent,
  processDueAutomationEvents,
} from "../modules/inbox/automation-worker";
import { decryptWorkspaceSecret } from "../modules/tools/secrets-vault";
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

import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "We open at 9.";

const spy = vi.hoisted(() => ({
  modelCalls: [] as StreamGenerationInput[],
}));

// The wait for an album's caption: over at once, unless a test holds it.
const sleep = vi.hoisted(() =>
  vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve()),
);
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: sleep,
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
// Recorded Bot API
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function fixture(name: string): Json {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/telegram/${name}.json`, import.meta.url), {
      encoding: "utf8",
    }),
  ) as Json;
}

interface BotApiRequest {
  token: string;
  method: string;
  body: Json;
}

const telegram = {
  requests: [] as BotApiRequest[],
  // Per-method queue of recorded answers that replace the default once.
  overrides: new Map<string, Array<{ status: number; body: Json }>>(),
  fileBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
  // Holds the next sendMessage until released; it reaches Telegram (is
  // recorded) only then, like a slow request overtaken by a later one.
  holdNext: null as { reached: () => void; release: Promise<void> } | null,
};

const DEFAULT_ANSWERS: Record<string, string> = {
  setWebhook: "set-webhook",
  deleteWebhook: "delete-webhook",
  sendMessage: "send-message",
  sendPhoto: "send-photo",
  answerCallbackQuery: "answer-callback-query",
  getFile: "get-file",
};

function override(method: string, name: string, status: number) {
  const queue = telegram.overrides.get(method) ?? [];
  queue.push({ status, body: fixture(name) });
  telegram.overrides.set(method, queue);
}

function jsonResponse(status: number, body: Json): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function botApi(url: string, init?: RequestInit): Promise<Response> {
  const file = /^https:\/\/api\.telegram\.org\/file\/bot([^/]+)\/(.+)$/.exec(
    url,
  );
  if (file) {
    telegram.requests.push({
      token: file[1]!,
      method: "file",
      body: { path: file[2] },
    });
    return new Response(telegram.fileBytes, { status: 200 });
  }
  const call = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
  if (!call) throw new Error(`Unexpected Bot API URL in test: ${url}`);
  const [, token, method] = call as unknown as [string, string, string];
  const body = JSON.parse(
    typeof init?.body === "string" ? init.body : "{}",
  ) as Json;
  const hold = method === "sendMessage" ? telegram.holdNext : null;
  if (hold) {
    telegram.holdNext = null;
    hold.reached();
    await hold.release;
  }
  telegram.requests.push({ token, method, body });
  const queued = telegram.overrides.get(method)?.shift();
  if (queued) return jsonResponse(queued.status, queued.body);
  if (method === "getMe") {
    // The recorded bot, with the id its token carries.
    const me = fixture("get-me");
    const result = { ...(me.result as Json), id: Number(token.split(":")[0]) };
    return jsonResponse(200, { ...me, result });
  }
  const name = DEFAULT_ANSWERS[method];
  if (!name) throw new Error(`No recorded answer for ${method}`);
  return jsonResponse(200, fixture(name));
}

const requestsOf = (method: string) =>
  telegram.requests.filter((r) => r.method === method);

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-7);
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
    "/channels/telegram",
    createTelegramWebhookRouter({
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
  const email = `tg-${label}-${RUN_ID}@example.com`;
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

const botsPath = (orgId: string) =>
  `/api/organizations/${orgId}/channels/telegram/bots`;
const inboxPath = (orgId: string, conversationId: string) =>
  `/api/organizations/${orgId}/inbox/conversations/${conversationId}`;
const imagePath = (orgId: string, messageId: string) =>
  `/api/organizations/${orgId}/channels/telegram/messages/${messageId}/image`;

function botToken(): string {
  seq += 1;
  return `7${RUN_DIGITS}${String(seq).padStart(3, "0")}:AAH${RUN_ID}x${seq}${"k".repeat(28)}`;
}

function nextUpdateId(): number {
  seq += 1;
  return Number(`${RUN_DIGITS}${String(seq).padStart(3, "0")}`);
}

function nextChatId(): number {
  seq += 1;
  return Number(`9${RUN_DIGITS}${String(seq).padStart(3, "0")}`);
}

/** A recorded update, re-addressed to a fresh update id and chat. */
function recordedUpdate(
  name: string,
  opts: { chatId: number; updateId?: number },
): Json {
  const update = fixture(name);
  const readdress = (value: Json | undefined) => {
    if (!value) return;
    const chat = value.chat as Json | undefined;
    if (chat?.type === "private") chat.id = opts.chatId;
    const from = value.from as Json | undefined;
    if (from && from.is_bot !== true) from.id = opts.chatId;
  };
  readdress(update.message as Json | undefined);
  const query = update.callback_query as Json | undefined;
  if (query) {
    readdress(query);
    readdress(query.message as Json | undefined);
  }
  update.update_id = opts.updateId ?? nextUpdateId();
  return update;
}

async function postUpdate(
  channelId: string,
  update: Json,
  secret: string | null,
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (secret !== null) headers["x-telegram-bot-api-secret-token"] = secret;
  const res = await webhookApp.request(
    `${ORIGIN}/api/channels/telegram/webhook/${channelId}`,
    { method: "POST", headers, body: JSON.stringify(update) },
  );
  await flushTurns();
  return res;
}

interface ConnectedBot {
  id: string;
  token: string;
  secret: string;
}

async function connectBot(
  owner: Actor,
  orgId: string,
  agentId: string,
): Promise<ConnectedBot> {
  const token = botToken();
  const before = requestsOf("setWebhook").length;
  const created = await json<{ bot: { id: string } }>(
    call(owner, "POST", botsPath(orgId), { agentId, botToken: token }),
    201,
  );
  const setWebhook = requestsOf("setWebhook")[before];
  expect(setWebhook?.token).toBe(token);
  return {
    id: created.bot.id,
    token,
    secret: String(setWebhook!.body.secret_token),
  };
}

async function telegramThread(workspaceId: string, chatId: number) {
  const convs = await db
    .select()
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.channel, "telegram"),
      ),
    );
  const conv = convs.find((c) => c.visitorId.endsWith(`:${chatId}`));
  if (!conv) return null;
  const messages = await db
    .select()
    .from(message)
    .where(eq(message.conversationId, conv.id))
    .orderBy(asc(message.createdAt), asc(message.id));
  return { conversation: conv, messages };
}

let ownerA: Actor;
let memberA: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;
let botA: ConnectedBot;
let botB: ConnectedBot;
const realFetch = globalThis.fetch;

describe("Issue #522: Telegram channel", () => {
  beforeAll(async () => {
    // No test may reach the real Bot API.
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (
        String(input instanceof Request ? input.url : input).includes(
          "api.telegram.org",
        )
      ) {
        throw new Error("Real Telegram call in a test");
      }
      return realFetch(input, init);
    });
    setTelegramClientForTest(
      createFetchTelegramClient((url, init) => botApi(url, init)),
    );

    [ownerA, memberA, ownerB] = await Promise.all([
      signIn("owner-a"),
      signIn("member-a"),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(ownerA, `tg-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `tg-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: memberA.id, organizationId: orgA, role: "member" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "tg-a", status: "active" },
        { workspaceId: orgB, name: "B", slug: "tg-b", status: "active" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
    botA = await connectBot(ownerA, orgA, agentA);
    botB = await connectBot(ownerB, orgB, agentB);
  }, 60_000);

  afterAll(async () => {
    setTelegramClientForTest(null);
    vi.unstubAllGlobals();
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  beforeEach(() => {
    spy.modelCalls.length = 0;
    sleep.mockClear();
    telegram.overrides.clear();
  });

  describe("connecting a bot", () => {
    it("validates the token, registers the webhook with a secret and stores both protected", async () => {
      const webhook = requestsOf("setWebhook").find(
        (r) => r.token === botA.token,
      );
      expect(webhook!.body).toMatchObject({
        allowed_updates: ["message", "callback_query"],
      });
      expect(String(webhook!.body.url)).toMatch(
        new RegExp(`/api/channels/telegram/webhook/${botA.id}$`),
      );
      expect(botA.secret).toMatch(/^[A-Za-z0-9_-]{32,256}$/);
      expect(requestsOf("getMe").some((r) => r.token === botA.token)).toBe(
        true,
      );

      const [row] = await db
        .select()
        .from(telegramChannel)
        .where(eq(telegramChannel.id, botA.id));
      expect(row).toMatchObject({
        workspaceId: orgA,
        agentId: agentA,
        botId: botA.token.split(":")[0],
        botUsername: "baynun_support_bot",
        status: "connected",
      });
      expect(row!.botTokenEncrypted).toMatch(/^v1:/);
      expect(row!.botTokenEncrypted).not.toContain(botA.token);
      expect(
        decryptWorkspaceSecret(
          orgA,
          `telegram:${botA.id}:bot_token`,
          row!.botTokenEncrypted,
        ),
      ).toBe(botA.token);
      expect(row!.webhookSecretHash).toBe(
        createHash("sha256").update(botA.secret).digest("hex"),
      );

      const list = await json<{ bots: Json[] }>(
        call(ownerA, "GET", botsPath(orgA)),
        200,
      );
      expect(list.bots).toHaveLength(1);
      expect(list.bots[0]).toMatchObject({
        id: botA.id,
        status: "connected",
        botUsername: "baynun_support_bot",
        agentId: agentA,
      });
      const serialized = JSON.stringify(list);
      expect(serialized).not.toContain(botA.token);
      expect(serialized).not.toContain(botA.secret);

      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "telegram.bot_connected"),
          ),
        );
      expect(audit?.resourceId).toBe(botA.id);
      expect(JSON.stringify(audit?.diff)).not.toContain(botA.token);
    });

    it("refuses a revoked token and a failed webhook, keeping nothing", async () => {
      override("getMe", "error-unauthorized", 401);
      const revoked = await json<{ code: string }>(
        call(ownerA, "POST", botsPath(orgA), {
          agentId: agentA,
          botToken: botToken(),
        }),
        422,
      );
      expect(revoked.code).toBe("telegram.invalid_token");

      override("setWebhook", "error-bad-webhook", 400);
      const failed = await json<{ code: string }>(
        call(ownerA, "POST", botsPath(orgA), {
          agentId: agentA,
          botToken: botToken(),
        }),
        502,
      );
      expect(failed.code).toBe("telegram.webhook_failed");

      const rows = await db
        .select({ id: telegramChannel.id })
        .from(telegramChannel)
        .where(eq(telegramChannel.workspaceId, orgA));
      expect(rows.map((r) => r.id)).toEqual([botA.id]);
    });

    it("rejects a malformed token, members, and a bot already connected elsewhere", async () => {
      await json(
        call(ownerA, "POST", botsPath(orgA), {
          agentId: agentA,
          botToken: "not-a-token",
        }),
        422,
      );
      await json(
        call(memberA, "POST", botsPath(orgA), {
          agentId: agentA,
          botToken: botToken(),
        }),
        403,
      );
      // Workspace B pastes A's token: one bot, one webhook, one workspace.
      const taken = await json<{ code: string }>(
        call(ownerB, "POST", botsPath(orgB), {
          agentId: agentB,
          botToken: botA.token,
        }),
        409,
      );
      expect(taken.code).toBe("telegram.bot_taken");
      // A's webhook was never re-pointed.
      expect(
        requestsOf("setWebhook").filter((r) => r.token === botA.token),
      ).toHaveLength(1);
      // An agent of another workspace is never accepted.
      await json(
        call(ownerA, "POST", botsPath(orgA), {
          agentId: agentB,
          botToken: botToken(),
        }),
        404,
      );
    });
  });

  describe("webhook", () => {
    it("refuses a missing or wrong secret and another bot's secret alike", async () => {
      const chatId = nextChatId();
      const update = recordedUpdate("update-text", { chatId });
      const missing = await postUpdate(botA.id, update, null);
      const wrong = await postUpdate(botA.id, update, `${botA.secret}x`);
      const crossBot = await postUpdate(botA.id, update, botB.secret);
      const unknown = await postUpdate("no-such-channel", update, botA.secret);
      for (const res of [missing, wrong, crossBot, unknown]) {
        expect(res.status).toBe(401);
      }
      expect(await telegramThread(orgA, chatId)).toBeNull();
      expect(await telegramThread(orgB, chatId)).toBeNull();
    });

    it("stores a text message in the bot's workspace, answers it and is idempotent on update_id", async () => {
      const chatId = nextChatId();
      const update = recordedUpdate("update-text", { chatId });
      const sendsBefore = requestsOf("sendMessage").length;

      const res = await postUpdate(botA.id, update, botA.secret);
      expect(res.status).toBe(200);

      const thread = await telegramThread(orgA, chatId);
      expect(thread?.conversation).toMatchObject({
        agentId: agentA,
        channel: "telegram",
        status: "active",
        handlingMode: "ai",
      });
      expect(thread!.messages.map((m) => [m.senderType, m.content])).toEqual([
        ["visitor", "متى تفتحون؟"],
        ["agent", AI_TEXT],
      ]);
      expect(thread!.messages[0]!.providerMessageId).toBe(
        `tg:${botA.id}:${Number(update.update_id)}`,
      );
      expect(thread!.messages[1]!.deliveryStatus).toBe("sent");
      expect(spy.modelCalls).toHaveLength(1);

      const sends = requestsOf("sendMessage").slice(sendsBefore);
      expect(sends).toHaveLength(1);
      expect(sends[0]).toMatchObject({
        token: botA.token,
        body: { chat_id: String(chatId), text: AI_TEXT },
      });

      const [customer] = await db
        .select()
        .from(contact)
        .where(eq(contact.id, thread!.conversation.contactId!));
      expect(customer).toMatchObject({
        workspaceId: orgA,
        name: "Sara Khalid",
        channel: "telegram",
      });

      // Telegram redelivers the same update: nothing new, no second answer.
      const replay = await postUpdate(botA.id, update, botA.secret);
      expect(replay.status).toBe(200);
      expect((await telegramThread(orgA, chatId))!.messages).toHaveLength(2);
      expect(requestsOf("sendMessage").slice(sendsBefore)).toHaveLength(1);
      expect(spy.modelCalls).toHaveLength(1);

      // The same chat never leaks into workspace B.
      expect(await telegramThread(orgB, chatId)).toBeNull();
    });

    it("emits conversation.created once for a new chat (issue #495)", async () => {
      const [hook] = await db
        .insert(webhookEndpoint)
        .values({
          workspaceId: orgA,
          url: "https://hooks.example.com/telegram",
          events: ["conversation.created"],
          encryptedSecret: "unused",
        })
        .returning({ id: webhookEndpoint.id });
      try {
        const chatId = nextChatId();
        const update = recordedUpdate("update-text", { chatId });
        expect((await postUpdate(botA.id, update, botA.secret)).status).toBe(
          200,
        );
        // A later message in the same chat is not a new conversation.
        const next = recordedUpdate("update-text", { chatId });
        expect((await postUpdate(botA.id, next, botA.secret)).status).toBe(200);

        const thread = await telegramThread(orgA, chatId);
        const events = await db
          .select({ body: outboxEvent.body })
          .from(outboxEvent)
          .where(
            and(
              eq(outboxEvent.endpointId, hook!.id),
              eq(outboxEvent.type, "conversation.created"),
            ),
          );
        expect(
          events.map((e) => (JSON.parse(e.body) as { data: unknown }).data),
        ).toEqual([
          {
            conversationId: thread!.conversation.id,
            agentId: agentA,
            channel: "telegram",
          },
        ]);
      } finally {
        await db
          .delete(webhookEndpoint)
          .where(eq(webhookEndpoint.id, hook!.id));
      }
    });

    it("adds a message to the conversation another was merged into (issue #518)", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const kept = (await telegramThread(orgA, chatId))!.conversation;
      // A conversation of the same chat merged into the first, with a newer
      // message than it (merged while still in the continuity window).
      const [merged] = await db
        .insert(conversation)
        .values({
          workspaceId: orgA,
          agentId: kept.agentId,
          contactId: kept.contactId,
          visitorId: kept.visitorId,
          channel: "telegram",
          status: "closed",
          mergedIntoId: kept.id,
          lastMessageAt: new Date(Date.now() + 60_000),
        })
        .returning();

      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      expect(await visitorMessages(kept.id)).toHaveLength(2);
      expect(await visitorMessages(merged!.id)).toHaveLength(0);
    });

    it("routes each bot's updates to its own workspace only", async () => {
      const chatId = nextChatId();
      const updateId = nextUpdateId();
      await postUpdate(
        botB.id,
        recordedUpdate("update-text", { chatId, updateId }),
        botB.secret,
      );
      const inB = await telegramThread(orgB, chatId);
      expect(inB?.conversation.agentId).toBe(agentB);
      expect(await telegramThread(orgA, chatId)).toBeNull();
      // B's answer went out through B's bot, never A's.
      const sends = requestsOf("sendMessage").filter(
        (r) => r.body.chat_id === String(chatId),
      );
      expect(sends.map((r) => r.token)).toEqual([botB.token]);

      // The same update id at A's bot is a different update: stored at A.
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId, updateId }),
        botA.secret,
      );
      expect((await telegramThread(orgA, chatId))?.messages[0]).toMatchObject({
        providerMessageId: `tg:${botA.id}:${updateId}`,
      });
      expect((await telegramThread(orgB, chatId))!.messages).toHaveLength(2);
    });

    it("greets /start without the model, and ignores group chats and edits", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-start", { chatId }),
        botA.secret,
      );
      const thread = await telegramThread(orgA, chatId);
      expect(thread!.messages.map((m) => m.senderType)).toEqual([
        "visitor",
        "agent",
      ]);
      expect(thread!.messages[1]!.deliveryStatus).toBe("sent");
      expect(spy.modelCalls).toHaveLength(0);

      const before = telegram.requests.length;
      for (const name of ["update-group", "update-edited"]) {
        const res = await postUpdate(
          botA.id,
          recordedUpdate(name, { chatId }),
          botA.secret,
        );
        expect(res.status).toBe(200);
      }
      expect((await telegramThread(orgA, chatId))!.messages).toHaveLength(2);
      expect(telegram.requests.length).toBe(before);
    });

    it.each([
      { kind: "a photo without a caption", part: {} },
      {
        kind: "a voice message",
        part: { photo: undefined, voice: { file_id: "voice-1", duration: 3 } },
      },
    ])(
      "puts $kind to an agent that is not live in the waiting list (issue #1061)",
      async ({ part }) => {
        const chatId = nextChatId();
        const update = recordedUpdate("update-photo", { chatId });
        Object.assign(update.message as Json, { caption: undefined }, part);
        await withAgentStatus(agentA, "paused", () =>
          postUpdate(botA.id, update, botA.secret),
        );
        const thread = await telegramThread(orgA, chatId);
        expect(await staffStateOf(thread!.conversation.id)).toEqual(
          handedOff("agent_not_live"),
        );
        expect(spy.modelCalls).toHaveLength(0);
      },
    );

    it("leaves a /start to an agent that is not live alone", async () => {
      const chatId = nextChatId();
      await withAgentStatus(agentA, "paused", () =>
        postUpdate(
          botA.id,
          recordedUpdate("update-start", { chatId }),
          botA.secret,
        ),
      );
      const thread = await telegramThread(orgA, chatId);
      expect(await staffStateOf(thread!.conversation.id)).toEqual({
        status: "active",
        reason: null,
        alerts: [],
      });
    });

    it("puts a message to an agent that is not live in the waiting list, once (issue #1061)", async () => {
      const chatId = nextChatId();
      const update = recordedUpdate("update-text", { chatId });
      const sendsBefore = requestsOf("sendMessage").length;
      await withAgentStatus(agentA, "paused", async () => {
        await postUpdate(botA.id, update, botA.secret);
        await postUpdate(botA.id, update, botA.secret);
      });
      const thread = await telegramThread(orgA, chatId);
      expect(await staffStateOf(thread!.conversation.id)).toEqual(
        handedOff("agent_not_live"),
      );
      // The customer is told once that the team will reply.
      expect(await repliesOf(thread!.conversation.id)).toEqual([TEAM_REPLY.ar]);
      expect(requestsOf("sendMessage").slice(sendsBefore)).toHaveLength(1);
      expect(spy.modelCalls).toHaveLength(0);
    });

    it("answers a photo without a caption once and hands it to staff (issue #1062)", async () => {
      const chatId = nextChatId();
      const photo = () => {
        const update = recordedUpdate("update-photo", { chatId });
        delete (update.message as Json).caption;
        return update;
      };
      const first = photo();
      const sendsBefore = requestsOf("sendMessage").length;
      // The photo, its redelivery and a second photo.
      for (const update of [first, first, photo()]) {
        await postUpdate(botA.id, update, botA.secret);
      }
      const thread = await telegramThread(orgA, chatId);
      const id = thread!.conversation.id;
      expect(await mediaNoticesOf(id)).toEqual([MEDIA_NOTICE.ar]);
      expect(await staffStateOf(id)).toEqual(handedOff("media_only"));
      expect(requestsOf("sendMessage").slice(sendsBefore)).toHaveLength(1);
      expect(spy.modelCalls).toHaveLength(0);
    });

    it.each([
      { words: "مرحبا", agentLanguage: "en", notice: MEDIA_NOTICE.ar },
      { words: "Hello", agentLanguage: "ar", notice: MEDIA_NOTICE.en },
      {
        words: "[عاجل] متى تفتحون؟",
        agentLanguage: "en",
        notice: MEDIA_NOTICE.ar,
      },
      {
        words: "[urgent] When do you open?",
        agentLanguage: "ar",
        notice: MEDIA_NOTICE.en,
      },
      { words: null, agentLanguage: "ar", notice: MEDIA_NOTICE.ar },
      { words: null, agentLanguage: "en", notice: MEDIA_NOTICE.en },
    ] as const)(
      "the notice is in the language of the customer's own words, never a /start: $words, agent $agentLanguage",
      async ({ words, agentLanguage, notice }) => {
        const chatId = nextChatId();
        await db
          .update(agent)
          .set({ branding: { language: agentLanguage } })
          .where(eq(agent.id, agentA));
        try {
          if (words) {
            const text = recordedUpdate("update-text", { chatId });
            (text.message as Json).text = words;
            await postUpdate(botA.id, text, botA.secret);
          }
          const photo = recordedUpdate("update-photo", { chatId });
          delete (photo.message as Json).caption;
          for (const update of [
            recordedUpdate("update-start", { chatId }),
            photo,
          ]) {
            await postUpdate(botA.id, update, botA.secret);
          }
        } finally {
          await db
            .update(agent)
            .set({ branding: null })
            .where(eq(agent.id, agentA));
        }
        const thread = await telegramThread(orgA, chatId);
        expect(await mediaNoticesOf(thread!.conversation.id)).toEqual([notice]);
      },
    );

    it("a file's name is not the customer's language", async () => {
      const chatId = nextChatId();
      const file = recordedUpdate("update-photo", { chatId });
      const sent = file.message as Json;
      delete sent.caption;
      delete sent.photo;
      sent.document = {
        file_id: "contract",
        file_name: "عقد الإيجار.pdf",
        mime_type: "application/pdf",
      };
      await db
        .update(agent)
        .set({ branding: { language: "en" } })
        .where(eq(agent.id, agentA));
      try {
        await postUpdate(botA.id, file, botA.secret);
      } finally {
        await db
          .update(agent)
          .set({ branding: null })
          .where(eq(agent.id, agentA));
      }
      const thread = await telegramThread(orgA, chatId);
      expect(await mediaNoticesOf(thread!.conversation.id)).toEqual([
        MEDIA_NOTICE.en,
      ]);
    });

    it.each(["[VIP] When do you open?", "When do you open?"])(
      "an album captioned %s is answered like one photo",
      async (caption) => {
        const chatId = nextChatId();
        const [question, second] = ["question", "second"].map((part) => {
          const update = recordedUpdate("update-photo", { chatId });
          const msg = update.message as Json;
          msg.media_group_id = `album-${chatId}`;
          if (part === "second") delete msg.caption;
          else msg.caption = caption;
          return update;
        });
        await postUpdate(botA.id, question!, botA.secret);
        await postUpdate(botA.id, second!, botA.secret);
        const thread = await telegramThread(orgA, chatId);
        const id = thread!.conversation.id;
        expect(spy.modelCalls).toHaveLength(1);
        expect(await mediaNoticesOf(id)).toEqual([]);
        expect(await staffStateOf(id)).toEqual({
          status: "active",
          reason: null,
          alerts: [],
        });
      },
    );

    it("an album whose caption is stored after another photo is still answered", async () => {
      const chatId = nextChatId();
      const [plain, question] = ["plain", "question"].map((part) => {
        const update = recordedUpdate("update-photo", { chatId });
        const msg = update.message as Json;
        msg.media_group_id = `album-${chatId}`;
        if (part === "plain") delete msg.caption;
        return update;
      });
      let endWait: (() => void) | undefined;
      sleep.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          endWait = resolve;
        }),
      );
      try {
        const plainTurn = postUpdate(botA.id, plain!, botA.secret);
        // The photo's turn is waiting, or already over without the fix.
        await vi.waitFor(async () => {
          const thread = await telegramThread(orgA, chatId);
          expect(
            sleep.mock.calls.length > 0 ||
              thread?.conversation.status === "waiting",
          ).toBe(true);
        });
        const captionTurn = postUpdate(botA.id, question!, botA.secret);
        await vi.waitFor(async () => {
          const thread = await telegramThread(orgA, chatId);
          expect(
            thread!.messages.filter((m) => m.senderType === "visitor"),
          ).toHaveLength(2);
        });
        endWait?.();
        await Promise.all([plainTurn, captionTurn]);
      } finally {
        endWait?.();
      }
      const id = (await telegramThread(orgA, chatId))!.conversation.id;
      expect(spy.modelCalls).toHaveLength(1);
      expect(await mediaNoticesOf(id)).toEqual([]);
      expect(await staffStateOf(id)).toEqual({
        status: "active",
        reason: null,
        alerts: [],
      });
    });

    it("an album without any caption goes to staff once", async () => {
      const chatId = nextChatId();
      await Promise.all(
        [1, 2].map(() => {
          const update = recordedUpdate("update-photo", { chatId });
          const msg = update.message as Json;
          msg.media_group_id = `album-${chatId}`;
          delete msg.caption;
          return postUpdate(botA.id, update, botA.secret);
        }),
      );
      const id = (await telegramThread(orgA, chatId))!.conversation.id;
      expect(await mediaNoticesOf(id)).toEqual([MEDIA_NOTICE.ar]);
      expect(await staffStateOf(id)).toEqual(handedOff("media_only"));
      expect(spy.modelCalls).toHaveLength(0);
    });

    it("stores a photo with its caption and serves it to the workspace's staff only", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-photo", { chatId }),
        botA.secret,
      );
      const thread = await telegramThread(orgA, chatId);
      const photo = thread!.messages[0]!;
      expect(photo.content).toBe("هل هذا المنتج متوفر؟");
      expect(photo.metadata).toMatchObject({
        channel: "telegram",
        type: "image",
        telegram: {
          channelId: botA.id,
          fileId: "AgACAgQAAxkBAAM9Z1cccccccccccccccccccccccccccccccc",
        },
      });
      // The caption is a question the AI answers.
      expect(spy.modelCalls).toHaveLength(1);

      const res = await call(memberA, "GET", imagePath(orgA, photo.id));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/jpeg");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(
        telegram.fileBytes,
      );
      const [getFile] = requestsOf("getFile").slice(-1);
      expect(getFile).toMatchObject({
        token: botA.token,
        body: { file_id: "AgACAgQAAxkBAAM9Z1cccccccccccccccccccccccccccccccc" },
      });

      // Another workspace's owner: refused before any lookup.
      expect(
        (await call(ownerB, "GET", imagePath(orgA, photo.id))).status,
      ).toBe(403);
      // B's own path with A's message id: not found.
      expect(
        (await call(ownerB, "GET", imagePath(orgB, photo.id))).status,
      ).toBe(404);
      // A text message has no image.
      expect(
        (await call(memberA, "GET", imagePath(orgA, thread!.messages[1]!.id)))
          .status,
      ).toBe(404);
    });

    it("stores a button press as the pressed label and answers the callback", async () => {
      const chatId = nextChatId();
      const update = recordedUpdate("update-callback", { chatId });
      await postUpdate(botA.id, update, botA.secret);
      const thread = await telegramThread(orgA, chatId);
      expect(thread!.messages[0]).toMatchObject({
        senderType: "visitor",
        content: "نعم، احجز لي",
        metadata: {
          type: "button",
          telegram: { callbackData: "b:0" },
        },
      });
      const answered = requestsOf("answerCallbackQuery").slice(-1)[0];
      expect(answered).toMatchObject({
        token: botA.token,
        body: { callback_query_id: "2200417382915830123" },
      });
      expect(spy.modelCalls.at(-1)?.messages?.at(-1)).toMatchObject({
        role: "user",
      });
    });
  });

  describe("inbox and handoff", () => {
    it("stays silent once staff take over; staff send text, an image and buttons", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const conv = (await telegramThread(orgA, chatId))!.conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );

      spy.modelCalls.length = 0;
      const sendsBefore = requestsOf("sendMessage").length;
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      expect(spy.modelCalls).toHaveLength(0);
      expect(requestsOf("sendMessage")).toHaveLength(sendsBefore);

      const text = await json<{ message: Json }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Hi Sara, a teammate here.",
          buttons: ["نعم", "لا"],
        }),
        201,
      );
      expect(text.message).toMatchObject({
        senderType: "human",
        deliveryStatus: "sent",
      });
      const sent = requestsOf("sendMessage").slice(-1)[0]!;
      expect(sent).toMatchObject({
        token: botA.token,
        body: {
          chat_id: String(chatId),
          text: "Hi Sara, a teammate here.",
          reply_markup: {
            inline_keyboard: [
              [{ text: "نعم", callback_data: "b:0" }],
              [{ text: "لا", callback_data: "b:1" }],
            ],
          },
        },
      });

      const photo = await json<{ message: Json }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Our menu",
          imageUrl: "https://cdn.example.com/menu.jpg",
        }),
        201,
      );
      expect(photo.message.deliveryStatus).toBe("sent");
      expect(requestsOf("sendPhoto").slice(-1)[0]).toMatchObject({
        token: botA.token,
        body: {
          chat_id: String(chatId),
          photo: "https://cdn.example.com/menu.jpg",
          caption: "Our menu",
        },
      });

      // Only https image links, and a caption Telegram accepts.
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "x",
          imageUrl: "http://cdn.example.com/menu.jpg",
        }),
        422,
      );
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "x".repeat(1025),
          imageUrl: "https://cdn.example.com/menu.jpg",
        }),
        422,
      );
    });

    it("records a failed send and re-sends it on retry", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const conv = (await telegramThread(orgA, chatId))!.conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );

      override("sendMessage", "error-blocked", 403);
      const failed = await json<{ message: { id: string } & Json }>(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "Are you still there?",
        }),
        201,
      );
      expect(failed.message).toMatchObject({ deliveryStatus: "failed" });
      const [row] = await db
        .select()
        .from(message)
        .where(eq(message.id, failed.message.id));
      expect(row!.metadata).toMatchObject({
        deliveryError: { code: "blocked", source: "send" },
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
      expect(retried.message).toMatchObject({ deliveryStatus: "sent" });
      const [after] = await db
        .select()
        .from(message)
        .where(eq(message.id, failed.message.id));
      expect(after!.metadata?.deliveryError).toBeUndefined();
    });

    it("a re-send clears the sender's alert, so the next message alerts again (issue #1061)", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const { id } = (await telegramThread(orgA, chatId))!.conversation;
      await json(call(memberA, "POST", `${inboxPath(orgA, id)}/takeover`), 200);
      override("sendMessage", "error-blocked", 403);
      const failed = await json<{ message: { id: string } }>(
        call(memberA, "POST", `${inboxPath(orgA, id)}/messages`, {
          content: "Are you still there?",
        }),
        201,
      );
      const write = () =>
        recordVisitorMessage({
          workspaceId: orgA,
          conversationId: id,
          content: "Hello?",
        });
      const replied = "A customer wrote in a conversation you handle";
      const alerts = async () => {
        const { notifications } = await json<{
          notifications: Array<{ title: string; resourceRef: string | null }>;
        }>(
          call(
            memberA,
            "GET",
            `/api/organizations/${orgA}/inbox/notifications?unread=true&limit=100`,
          ),
          200,
        );
        return notifications
          .filter((row) => row.resourceRef === id && row.title === replied)
          .map((row) => row.title);
      };
      await write();
      expect(await alerts()).toEqual([replied]);
      await json(
        call(
          memberA,
          "POST",
          `${inboxPath(orgA, id)}/messages/${failed.message.id}/retry`,
          {},
        ),
        200,
      );
      expect(await alerts()).toEqual([]);
      await write();
      expect(await alerts()).toEqual([replied]);
    });

    it("delivers a macro's and a rule's canned reply to the chat once (issue #567)", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const conv = (await telegramThread(orgA, chatId))!.conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );
      const [canned] = await db
        .insert(cannedResponse)
        .values({
          workspaceId: orgA,
          title: `Ack ${chatId}`,
          body: `On it (${chatId}).`,
        })
        .returning();
      const actions = [
        { type: "send_canned_reply" as const, cannedResponseId: canned!.id },
      ];
      const [macro] = await db
        .insert(inboxMacro)
        .values({ workspaceId: orgA, name: `Ack ${chatId}`, actions })
        .returning();
      const sentText = () =>
        requestsOf("sendMessage").filter(
          (r) =>
            r.body.text === canned!.body && r.body.chat_id === String(chatId),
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
          name: `Ack rule ${chatId}`,
          event: "message_received",
          actions,
        })
        .returning();
      try {
        await postUpdate(
          botA.id,
          recordedUpdate("update-text", { chatId }),
          botA.secret,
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

    it("sends a flow reply's quick replies as inline buttons (issue #494)", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const conv = (await telegramThread(orgA, chatId))!.conversation;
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

      const sendsBefore = requestsOf("sendMessage").length;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "A teammate here.",
        }),
        201,
      );
      const flowSend = requestsOf("sendMessage")
        .slice(sendsBefore)
        .find((r) => r.body.text === "Which branch?");
      expect(flowSend?.body.reply_markup).toEqual({
        inline_keyboard: [
          [{ text: "الرياض", callback_data: "b:0" }],
          [{ text: "جدة", callback_data: "b:1" }],
        ],
      });
    });

    it("leaves an appointment notice sent by email to the email outbox", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const conv = (await telegramThread(orgA, chatId))!.conversation;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/takeover`),
        200,
      );
      const [notice] = await db
        .insert(message)
        .values({
          conversationId: conv.id,
          senderType: "human",
          content: "Your appointment is confirmed.",
          deliveryStatus: "pending",
          metadata: {
            appointmentNotice: {
              outcome: { deliveredTo: "email", notReached: null },
            },
          },
        })
        .returning();

      const sendsBefore = requestsOf("sendMessage").length;
      await json(
        call(memberA, "POST", `${inboxPath(orgA, conv.id)}/messages`, {
          content: "See you then.",
        }),
        201,
      );
      const sends = requestsOf("sendMessage").slice(sendsBefore);
      expect(sends.map((r) => r.body.text)).toEqual(["See you then."]);
      const [row] = await db
        .select()
        .from(message)
        .where(eq(message.id, notice!.id));
      expect(row!.deliveryStatus).toBe("pending");
    });

    it("delivers an appointment notice to the Telegram chat once (issue #561)", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const conv = (await telegramThread(orgA, chatId))!.conversation;
      const requestedAt = new Date("2031-03-04T07:00:00.000Z");
      const [appt] = await db
        .insert(appointmentRequest)
        .values({
          workspaceId: orgA,
          agentId: agentA,
          conversationId: conv.id,
          requestedAt,
        })
        .returning();
      const confirm = `/api/organizations/${orgA}/appointments/${appt!.id}/confirm`;
      const reschedule = `/api/organizations/${orgA}/appointments/${appt!.id}/reschedule`;

      const sendsBefore = requestsOf("sendMessage").length;
      const first = await json<{ customerNotice: unknown }>(
        call(ownerA, "POST", confirm, { time: requestedAt.toISOString() }),
        200,
      );
      expect(first.customerNotice).toEqual({
        deliveredTo: "telegram",
        notReached: null,
        repeated: false,
        pending: false,
      });
      const sends = requestsOf("sendMessage").slice(sendsBefore);
      expect(sends).toHaveLength(1);
      expect(String(sends[0]!.body.chat_id)).toBe(String(chatId));

      const stored = await db
        .select()
        .from(message)
        .where(
          and(
            eq(message.conversationId, conv.id),
            eq(message.senderType, "human"),
          ),
        );
      expect(stored).toHaveLength(1);
      expect(stored[0]!.deliveryStatus).toBe("sent");
      expect(sends[0]!.body.text).toBe(stored[0]!.content);

      // A reschedule is a new notice; the same reschedule again is a repeat
      // that stores and sends nothing.
      const later = "2031-03-05T07:00:00.000Z";
      await json(call(ownerA, "POST", reschedule, { time: later }), 200);
      expect(requestsOf("sendMessage").slice(sendsBefore)).toHaveLength(2);
      const again = await json<{ customerNotice: unknown }>(
        call(ownerA, "POST", reschedule, { time: later }),
        200,
      );
      expect(again.customerNotice).toEqual({
        deliveredTo: "telegram",
        notReached: null,
        repeated: true,
        pending: false,
      });
      expect(requestsOf("sendMessage").slice(sendsBefore)).toHaveLength(2);
    });

    it("never pushes an outdated appointment notice (issue #561)", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const conv = (await telegramThread(orgA, chatId))!.conversation;
      const requestedAt = new Date("2031-04-04T07:00:00.000Z");
      const [appt] = await db
        .insert(appointmentRequest)
        .values({
          workspaceId: orgA,
          agentId: agentA,
          conversationId: conv.id,
          requestedAt,
          status: "confirmed",
          confirmedAt: requestedAt,
        })
        .returning();
      const notice = (key: string) => ({
        appointmentNotice: {
          appointmentRequestId: appt!.id,
          key,
          status: "confirmed",
          channel: "telegram",
          outcome: { deliveredTo: "telegram", notReached: null },
        },
      });
      // A confirm notice the process died before pushing, and an older one
      // of another appointment action left pending for two days.
      const [pending] = await db
        .insert(message)
        .values({
          conversationId: conv.id,
          senderType: "human",
          content: "Confirmed for Friday.",
          deliveryStatus: "pending",
          metadata: notice("confirm-key"),
        })
        .returning();
      const [stale] = await db
        .insert(message)
        .values({
          conversationId: conv.id,
          senderType: "human",
          content: "An old notice.",
          deliveryStatus: "pending",
          metadata: { appointmentNotice: { channel: "telegram" } },
          createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        })
        .returning();

      const sendsBefore = requestsOf("sendMessage").length;
      const cancelled = await json<{ customerNotice: unknown }>(
        call(
          ownerA,
          "POST",
          `/api/organizations/${orgA}/appointments/${appt!.id}/cancel`,
          {},
        ),
        200,
      );
      expect(cancelled.customerNotice).toMatchObject({
        deliveredTo: "telegram",
        pending: false,
      });
      const texts = requestsOf("sendMessage")
        .slice(sendsBefore)
        .map((r) => r.body.text);
      expect(texts).toHaveLength(1);
      expect(texts).not.toContain("Confirmed for Friday.");
      expect(texts).not.toContain("An old notice.");

      const rows = await db
        .select()
        .from(message)
        .where(inArray(message.id, [pending!.id, stale!.id]));
      const codeOf = (id: string) =>
        (
          rows.find((r) => r.id === id)?.metadata?.deliveryError as
            | { code?: string }
            | undefined
        )?.code;
      expect(rows.every((r) => r.deliveryStatus === "failed")).toBe(true);
      expect(codeOf(pending!.id)).toBe("superseded");
      expect(codeOf(stale!.id)).toBe("stale_pending");
    });

    it("refuses Telegram-only extras on other channels", async () => {
      const [conv] = await db
        .insert(conversation)
        .values({
          workspaceId: orgA,
          agentId: agentA,
          visitorId: `widget-${RUN_ID}`,
          channel: "widget",
          status: "human_handling",
          handlingMode: "human",
        })
        .returning();
      const refused = await json<{ code: string }>(
        call(memberA, "POST", `${inboxPath(orgA, conv!.id)}/messages`, {
          content: "Hello",
          buttons: ["Yes"],
        }),
        409,
      );
      expect(refused.code).toBe("message.telegram_only");
    });

    /** Holds the next sendMessage; resolves `atSend` when it is reached. */
    function holdNextSend() {
      let reached!: () => void;
      const atSend = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let release!: () => void;
      telegram.holdNext = {
        reached,
        release: new Promise<void>((resolve) => {
          release = resolve;
        }),
      };
      return { atSend, release };
    }

    async function telegramChatWith(
      replies: Array<Partial<typeof message.$inferInsert>>,
    ) {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const conv = (await telegramThread(orgA, chatId))!.conversation;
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
      return { conv, ids: rows.map((r) => r.id) };
    }

    it("keeps replies in order when two pushes overlap (issue #568)", async () => {
      const chatId = nextChatId();
      await postUpdate(
        botA.id,
        recordedUpdate("update-text", { chatId }),
        botA.secret,
      );
      const conv = (await telegramThread(orgA, chatId))!.conversation;
      const base = Date.now();
      await db.insert(message).values(
        ["Your booking is confirmed.", "Your booking is cancelled."].map(
          (content, i) => ({
            conversationId: conv.id,
            senderType: "human" as const,
            content,
            deliveryStatus: "pending" as const,
            createdAt: new Date(base + i),
          }),
        ),
      );

      let reached!: () => void;
      const atSend = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let release!: () => void;
      telegram.holdNext = {
        reached,
        release: new Promise<void>((resolve) => {
          release = resolve;
        }),
      };
      const sendsBefore = requestsOf("sendMessage").length;
      const target = { workspaceId: orgA, conversationId: conv.id };
      // Push A claims the first reply and is slow to send it.
      try {
        const pushA = deliverPendingTelegramReplies(target);
        await atSend;
        // Push B starts meanwhile: it must not overtake A.
        await deliverPendingTelegramReplies(target);
        release();
        await pushA;
      } finally {
        telegram.holdNext = null;
        release();
      }

      const texts = requestsOf("sendMessage")
        .slice(sendsBefore)
        .map((r) => r.body.text);
      expect(texts).toEqual([
        "Your booking is confirmed.",
        "Your booking is cancelled.",
      ]);
      const stored = await db
        .select({ content: message.content, status: message.deliveryStatus })
        .from(message)
        .where(
          and(
            eq(message.conversationId, conv.id),
            eq(message.senderType, "human"),
          ),
        )
        .orderBy(asc(message.createdAt));
      expect(stored.map((m) => m.status)).toEqual(["sent", "sent"]);
    });

    it("never sends a retried older reply alongside one in flight (issue #568)", async () => {
      const { conv, ids } = await telegramChatWith([
        { content: "Old reply", deliveryStatus: "failed" },
        { content: "New reply" },
      ]);
      const hold = holdNextSend();
      const sendsBefore = requestsOf("sendMessage").length;
      const target = { workspaceId: orgA, conversationId: conv.id };
      try {
        // Push A is slow to send the new reply.
        const pushA = deliverPendingTelegramReplies(target);
        await hold.atSend;
        // Staff retry the old one meanwhile; its push must wait for A.
        await db
          .update(message)
          .set({ deliveryStatus: "pending" })
          .where(eq(message.id, ids[0]!));
        await deliverPendingTelegramReplies(target);
        expect(requestsOf("sendMessage")).toHaveLength(sendsBefore);
        hold.release();
        await pushA;
      } finally {
        telegram.holdNext = null;
        hold.release();
      }
      expect(
        requestsOf("sendMessage")
          .slice(sendsBefore)
          .map((r) => r.body.text),
      ).toEqual(["New reply", "Old reply"]);
      expect((await staffReplies(conv.id)).map((m) => m.status)).toEqual([
        "sent",
        "sent",
      ]);
    });

    it("the sweep sends replies no push is left to send (issue #568)", async () => {
      // A push died mid-send 3 minutes ago, holding the first reply back;
      // the second has waited a minute with no push.
      const { conv } = await telegramChatWith([
        {
          content: "Interrupted",
          metadata: {
            telegram: {
              sendingAt: new Date(Date.now() - 3 * 60_000).toISOString(),
            },
          },
          createdAt: new Date(Date.now() - 4 * 60_000),
        },
        { content: "Waiting", createdAt: new Date(Date.now() - 60_000) },
      ]);
      // A newer push stops at the interrupted claim (under 2 minutes it
      // would still count as in flight; here it is stale and is failed).
      const sendsBefore = requestsOf("sendMessage").length;
      const swept = await sweepTelegramOutbox({ workspaceId: orgA });
      expect(swept.conversations).toBeGreaterThanOrEqual(1);
      expect(
        requestsOf("sendMessage")
          .slice(sendsBefore)
          .map((r) => r.body.text),
      ).toEqual(["Waiting"]);
      const stored = await staffReplies(conv.id);
      expect(stored.map((m) => m.status)).toEqual(["failed", "sent"]);
      expect(stored[0]!.metadata).toMatchObject({
        deliveryError: { code: "delivery_unconfirmed" },
      });
      // Nothing left: a second sweep finds no conversation of this chat.
      const again = await sweepTelegramOutbox({ workspaceId: orgA });
      expect(again.conversations).toBe(0);
    });
  });

  describe("disconnecting", () => {
    it("deletes the webhook and the token; the old secret then gets nothing in", async () => {
      const bot = await connectBot(ownerA, orgA, agentA);
      // Another workspace cannot disconnect it.
      await json(call(ownerB, "DELETE", `${botsPath(orgB)}/${bot.id}`), 404);

      const res = await json<{ webhookRemoved: boolean }>(
        call(ownerA, "DELETE", `${botsPath(orgA)}/${bot.id}`),
        200,
      );
      expect(res.webhookRemoved).toBe(true);
      expect(requestsOf("deleteWebhook").slice(-1)[0]).toMatchObject({
        token: bot.token,
        body: { drop_pending_updates: true },
      });
      const rows = await db
        .select()
        .from(telegramChannel)
        .where(eq(telegramChannel.id, bot.id));
      expect(rows).toHaveLength(0);

      const chatId = nextChatId();
      const late = await postUpdate(
        bot.id,
        recordedUpdate("update-text", { chatId }),
        bot.secret,
      );
      expect(late.status).toBe(401);
      expect(await telegramThread(orgA, chatId)).toBeNull();

      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "telegram.bot_disconnected"),
          ),
        );
      expect(audit?.resourceId).toBe(bot.id);
    });

    it("still removes the token when Telegram already revoked it", async () => {
      const bot = await connectBot(ownerA, orgA, agentA);
      override("deleteWebhook", "error-unauthorized", 401);
      const res = await json<{ webhookRemoved: boolean }>(
        call(ownerA, "DELETE", `${botsPath(orgA)}/${bot.id}`),
        200,
      );
      // A revoked token has no webhook left to remove.
      expect(res.webhookRemoved).toBe(true);
      expect(
        await db
          .select()
          .from(telegramChannel)
          .where(eq(telegramChannel.id, bot.id)),
      ).toHaveLength(0);
    });
  });
});

async function staffReplies(conversationId: string) {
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

async function visitorMessages(conversationId: string) {
  return db
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "visitor"),
      ),
    );
}
