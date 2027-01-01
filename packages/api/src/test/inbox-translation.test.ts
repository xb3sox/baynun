import { MockLanguageModelV4 } from "ai/test";
/**
 * Issue #516: two-way auto-translate in the inbox. Real HTTP calls through
 * `appRouter` with Better Auth sessions. No paid provider: the platform
 * gateway is the Vercel gateway over a fake model (`MockLanguageModelV4`)
 * that "translates" deterministically and reports fixed usage, so cost
 * events, the spend cap and the feature switches are exercised end to end.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  conversation,
  message,
  messageTranslation,
  organization,
  telegramChannel,
  user,
  workspaceAbuseConfig,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  createFetchTelegramClient,
  setTelegramClientForTest,
} from "../modules/channels/telegram/client";
import { telegramTokenAad } from "../modules/channels/telegram/secrets";
import {
  languageLetters,
  normalizeLanguage,
  parseTranslationReply,
  splitForTranslation,
  TRANSLATION_CHUNK_CHARS,
} from "../modules/inbox/translation";
import { encryptWorkspaceSecret } from "../modules/tools/secrets-vault";

type CallOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0];

const fake = vi.hoisted(() => ({
  calls: [] as { system: string; prompt: string }[],
  /** The platform has no live provider: the deterministic gateway answers. */
  offline: false,
  /** The provider call fails (still billed: usage is estimated). */
  fail: false,
  /** Only calls whose text contains this fail. */
  failOn: null as string | null,
}));

const USAGE = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

function promptText(options: CallOptions) {
  return options.prompt
    .map((m) =>
      typeof m.content === "string"
        ? m.content
        : m.content.map((part) => ("text" in part ? part.text : "")).join(""),
    )
    .join("\n");
}

/** Deterministic stand-in: `[<target>] <text>`, Arabic script is "ar". */
function fakeTranslation(options: CallOptions) {
  const system = options.prompt
    .filter((m) => m.role === "system")
    .map((m) => (typeof m.content === "string" ? m.content : ""))
    .join("\n");
  const prompt = promptText({
    ...options,
    prompt: options.prompt.filter((m) => m.role !== "system"),
  });
  fake.calls.push({ system, prompt });
  const target = /language code "([a-z]{2,3})"/.exec(system)?.[1] ?? "xx";
  const text = /<text>\n([\s\S]*)\n<\/text>/.exec(prompt)?.[1] ?? "";
  const sourceLanguage = /[؀-ۿ]/.test(text) ? "ar" : "en";
  return JSON.stringify({
    sourceLanguage,
    translation:
      sourceLanguage === target ? text : `[${target}] ${text.toUpperCase()}`,
  });
}

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () =>
      fake.offline
        ? actual.createDeterministicModelGateway()
        : actual.createVercelModelGateway(
            () =>
              new MockLanguageModelV4({
                doGenerate: async (options: CallOptions) => {
                  const text = fakeTranslation(options);
                  const prompt = fake.calls.at(-1)?.prompt ?? "";
                  if (
                    fake.fail ||
                    (fake.failOn && prompt.includes(fake.failOn))
                  )
                    throw new Error("provider down");
                  return {
                    content: [{ type: "text", text }],
                    finishReason: { unified: "stop", raw: undefined },
                    usage: USAGE,
                    warnings: [],
                  };
                },
              }),
          ),
  };
});

/** A customer message longer than one call and than WhatsApp's 4096. */
const PARAGRAPHS = [1, 2, 3, 4].map(
  (n) =>
    `الفقرة ${n}: ${"هذه رسالة طويلة عن طلبي الذي لم يصل بعد. ".repeat(30).trim()}`,
);
const LONG_MESSAGE = PARAGRAPHS.join("\n\n");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

interface Translation {
  language: string;
  messageLanguage: string | null;
  content: string;
  isOriginal: boolean;
}

interface ThreadMessage {
  id: string;
  senderType: string;
  content: string;
  translation: Translation | null;
}

async function signIn(label: string): Promise<Actor> {
  const email = `translate-${label}-${RUN_ID}@example.com`;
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

function call(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return Promise.resolve(
    appRouter.request(`${ORIGIN}${path}`, {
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
  const res = await call(owner, "POST", "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  const { id } = await json<{ id: string }>(res, 200);
  orgIds.push(id);
  return id;
}

const inbox = (orgId: string) => `/api/organizations/${orgId}/inbox`;

let owner: Actor;
let staff: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;

async function seedThread(
  workspaceId: string,
  texts: {
    senderType: "visitor" | "agent";
    content: string;
    metadata?: Record<string, unknown>;
  }[],
  status: "human_handling" | "active" = "human_handling",
) {
  const [conv] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId: workspaceId === orgA ? agentA : agentB,
      visitorId: `vis-${crypto.randomUUID().slice(0, 8)}`,
      channel: "widget",
      status,
      handlingMode: status === "active" ? "ai" : "human",
    })
    .returning();
  const ids: string[] = [];
  for (const [index, text] of texts.entries()) {
    const [row] = await db
      .insert(message)
      .values({
        conversationId: conv!.id,
        ...text,
        createdAt: new Date(Date.UTC(2030, 0, 1, 0, index)),
      })
      .returning();
    ids.push(row!.id);
  }
  return { conversationId: conv!.id, messageIds: ids };
}

/** Oldest first: tests read the newest with `.at(-1)`. */
async function costEvents(workspaceId: string) {
  return db
    .select()
    .from(aiCostEvent)
    .where(eq(aiCostEvent.workspaceId, workspaceId))
    .orderBy(aiCostEvent.createdAt);
}

async function threadMessages(actor: Actor, orgId: string, convId: string) {
  const body = await json<{ messages: ThreadMessage[] }>(
    call(actor, "GET", `${inbox(orgId)}/conversations/${convId}/messages`),
    200,
  );
  return body.messages;
}

const setLanguage = (actor: Actor, orgId: string, language: string | null) =>
  call(actor, "PUT", `${inbox(orgId)}/translation/language`, { language });

const setEnabled = (actor: Actor, orgId: string, enabled: boolean) =>
  call(actor, "PUT", `${inbox(orgId)}/translation`, { enabled });

describe("Issue #516: two-way auto-translate", () => {
  beforeAll(async () => {
    [owner, staff, ownerB] = await Promise.all([
      signIn("owner"),
      signIn("staff"),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(owner, `translate-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `translate-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: staff.id, organizationId: orgA, role: "member" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: `translate-a-${RUN_ID}` },
        { workspaceId: orgB, name: "B", slug: `translate-b-${RUN_ID}` },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("is off until an admin turns it on and staff pick a language", async () => {
    const settings = await json<{
      available: boolean;
      enabled: boolean;
      language: string | null;
      languages: string[];
    }>(call(staff, "GET", `${inbox(orgA)}/translation`), 200);
    expect(settings).toMatchObject({
      available: true,
      enabled: false,
      language: null,
    });
    expect(settings.languages).toEqual(expect.arrayContaining(["ar", "en"]));

    // Only admins switch the workspace feature.
    await json(setEnabled(staff, orgA, true), 403);

    // A staff member's language is their own and must be a known one.
    await json(setLanguage(staff, orgA, "klingon"), 422);
    expect(
      await json<{ language: string | null }>(
        setLanguage(staff, orgA, "en"),
        200,
      ),
    ).toEqual({ language: "en" });

    // Off: nothing is translated, the model is never called, and nothing is
    // stored or billed.
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "مرحبا، أين طلبي؟" },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    const off = await json<{ code: string }>(
      call(staff, "POST", `${path}/translations`, {
        messageIds: thread.messageIds,
      }),
      409,
    );
    expect(off.code).toBe("translation.disabled");
    const reply = await json<{ code: string }>(
      call(staff, "POST", `${path}/messages`, {
        content: "Hello",
        translate: true,
      }),
      409,
    );
    expect(reply.code).toBe("translation.disabled");
    expect(fake.calls).toHaveLength(0);
    expect(await costEvents(orgA)).toHaveLength(0);
    const stored = await db
      .select()
      .from(message)
      .where(eq(message.conversationId, thread.conversationId));
    expect(stored).toHaveLength(1);
    expect(
      (await threadMessages(staff, orgA, thread.conversationId))[0]
        ?.translation,
    ).toBeNull();

    expect(
      await json<{ enabled: boolean }>(setEnabled(owner, orgA, true), 200),
    ).toEqual({ enabled: true });
    expect(
      await json(call(staff, "GET", `${inbox(orgA)}/translation`), 200),
    ).toMatchObject({ enabled: true, language: "en" });
  });

  it("shows customer messages translated, keeps the original, and bills each translation once", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "مرحبا، أين طلبي؟" },
      { senderType: "agent", content: "سأتحقق من ذلك." },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    const before = (await costEvents(orgA)).length;
    fake.calls.length = 0;

    const body = await json<{
      translations: (Translation & { messageId: string })[];
      failedMessageIds: string[];
    }>(
      call(staff, "POST", `${path}/translations`, {
        messageIds: thread.messageIds,
      }),
      200,
    );
    // Customer messages only: the AI reply is not sent to the model.
    expect(body.failedMessageIds).toEqual([]);
    expect(body.translations).toEqual([
      {
        messageId: thread.messageIds[0],
        language: "en",
        messageLanguage: "ar",
        content: "[en] مرحبا، أين طلبي؟",
        isOriginal: false,
      },
    ]);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.prompt).toContain("مرحبا، أين طلبي؟");

    // Cost tracking like every other model call.
    const events = await costEvents(orgA);
    expect(events).toHaveLength(before + 1);
    const event = events.at(-1)!;
    expect(event).toMatchObject({
      agentId: agentA,
      promptTokens: 10,
      completionTokens: 5,
      status: "completed",
    });
    expect(Number(event.estimatedCostUsd)).toBeGreaterThan(0);

    // Stored once: asking again neither calls the model nor bills again.
    await json(
      call(staff, "POST", `${path}/translations`, {
        messageIds: thread.messageIds,
      }),
      200,
    );
    expect(fake.calls).toHaveLength(1);
    expect(await costEvents(orgA)).toHaveLength(before + 1);

    // The thread carries the translation; the original stays the content.
    const [visitor, ai] = await threadMessages(
      staff,
      orgA,
      thread.conversationId,
    );
    expect(visitor).toMatchObject({
      content: "مرحبا، أين طلبي؟",
      translation: {
        language: "en",
        messageLanguage: "ar",
        content: "[en] مرحبا، أين طلبي؟",
        isOriginal: false,
      },
    });
    expect(ai?.translation).toBeNull();

    // Another member without a language sees the plain thread.
    expect(
      (await threadMessages(owner, orgA, thread.conversationId))[0]
        ?.translation,
    ).toBeNull();
  });

  it("sends staff replies in the customer's language and stores both versions", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "هل يمكنني الدفع نقدا؟" },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    const before = (await costEvents(orgA)).length;
    fake.calls.length = 0;

    const { message: sent } = await json<{
      message: { id: string; content: string };
    }>(
      call(staff, "POST", `${path}/messages`, {
        content: "Yes, cash on delivery works.",
        translate: true,
      }),
      201,
    );
    // The customer's language is detected from their latest message (one
    // call), then the reply is translated into it (a second call).
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]!.system).toContain('language code "ar"');
    expect(sent.content).toBe("[ar] YES, CASH ON DELIVERY WORKS.");
    expect(await costEvents(orgA)).toHaveLength(before + 2);

    const [stored] = await db
      .select()
      .from(message)
      .where(eq(message.id, sent.id));
    expect(stored).toMatchObject({
      senderType: "human",
      senderRef: staff.id,
      content: "[ar] YES, CASH ON DELIVERY WORKS.",
    });
    const rows = await db
      .select()
      .from(messageTranslation)
      .where(eq(messageTranslation.messageId, sent.id));
    expect(rows).toEqual([
      expect.objectContaining({
        workspaceId: orgA,
        conversationId: thread.conversationId,
        language: "en",
        messageLanguage: "ar",
        content: "Yes, cash on delivery works.",
        isOriginal: true,
      }),
    ]);

    const messages = await threadMessages(staff, orgA, thread.conversationId);
    expect(messages.find((m) => m.id === sent.id)).toMatchObject({
      content: "[ar] YES, CASH ON DELIVERY WORKS.",
      translation: {
        language: "en",
        messageLanguage: "ar",
        content: "Yes, cash on delivery works.",
        isOriginal: true,
      },
    });

    // Without `translate` the reply goes out as typed.
    fake.calls.length = 0;
    const { message: plain } = await json<{ message: { content: string } }>(
      call(staff, "POST", `${path}/messages`, { content: "Thanks!" }),
      201,
    );
    expect(plain.content).toBe("Thanks!");
    expect(fake.calls).toHaveLength(0);
  });

  it("pushes a translated reply to Telegram, its image and buttons as typed", async () => {
    // The real Bot API client over a fake fetch answering with recorded
    // responses (as in telegram-channel.test.ts).
    const botApi: { method: string; body: Record<string, unknown> }[] = [];
    setTelegramClientForTest(
      createFetchTelegramClient(async (url, init) => {
        const method = /^https:\/\/api\.telegram\.org\/bot[^/]+\/(\w+)$/.exec(
          url,
        )?.[1];
        if (method !== "sendMessage" && method !== "sendPhoto") {
          throw new Error(`Unexpected Bot API call in test: ${url}`);
        }
        botApi.push({
          method,
          body: JSON.parse(
            typeof init?.body === "string" ? init.body : "{}",
          ) as Record<string, unknown>,
        });
        const fixture = method === "sendPhoto" ? "send-photo" : "send-message";
        return new Response(
          readFileSync(
            new URL(`./fixtures/telegram/${fixture}.json`, import.meta.url),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    try {
      const channelId = `tg-translate-${RUN_ID}`;
      const chatId = "512345678";
      await db.insert(telegramChannel).values({
        id: channelId,
        workspaceId: orgA,
        agentId: agentA,
        botId: `7${Date.now()}`,
        botTokenEncrypted: encryptWorkspaceSecret(
          orgA,
          telegramTokenAad(channelId),
          `7123456789:AAH${"k".repeat(32)}`,
        ),
        webhookSecretHash: "unused",
        status: "connected",
      });
      const [conv] = await db
        .insert(conversation)
        .values({
          workspaceId: orgA,
          agentId: agentA,
          visitorId: `tg:${channelId}:${chatId}`,
          channel: "telegram",
          status: "human_handling",
          handlingMode: "human",
        })
        .returning();
      await db.insert(message).values({
        conversationId: conv!.id,
        senderType: "visitor",
        content: "هل يمكنني الدفع نقدا؟",
      });
      const path = `${inbox(orgA)}/conversations/${conv!.id}/messages`;

      const draft = {
        draftId: crypto.randomUUID(),
        content: "Yes, cash on delivery works.",
        buttons: ["Track my order"],
        translate: true,
      };
      const send = () =>
        json<{
          message: { id: string; content: string; deliveryStatus: string };
        }>(call(staff, "POST", path, draft), 201);
      const { message: text } = await send();
      expect(text).toMatchObject({
        content: "[ar] YES, CASH ON DELIVERY WORKS.",
        deliveryStatus: "sent",
      });
      expect(botApi.at(-1)).toEqual({
        method: "sendMessage",
        body: {
          chat_id: chatId,
          text: "[ar] YES, CASH ON DELIVERY WORKS.",
          reply_markup: {
            inline_keyboard: [
              [{ text: "Track my order", callback_data: "b:0" }],
            ],
          },
        },
      });

      // Losing the HTTP response must not bill a second translation or
      // deliver a second Telegram message (#1283).
      const translations = fake.calls.length;
      expect((await send()).message.id).toBe(text.id);
      expect(fake.calls).toHaveLength(translations);
      expect(botApi).toHaveLength(1);

      const imageUrl = "https://example.com/receipt.png";
      const { message: photo } = await json<{
        message: { content: string; deliveryStatus: string };
      }>(
        call(staff, "POST", path, {
          content: "Here is your receipt.",
          imageUrl,
          translate: true,
        }),
        201,
      );
      expect(photo).toMatchObject({
        content: "[ar] HERE IS YOUR RECEIPT.",
        deliveryStatus: "sent",
      });
      expect(botApi.at(-1)).toEqual({
        method: "sendPhoto",
        body: {
          chat_id: chatId,
          photo: imageUrl,
          caption: "[ar] HERE IS YOUR RECEIPT.",
        },
      });
      expect(botApi).toHaveLength(2);
    } finally {
      setTelegramClientForTest(null);
    }
  });

  it("sends the reply as typed when the customer already writes in the staff language", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "Where is my order?" },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    const { message: sent } = await json<{
      message: { id: string; content: string };
    }>(
      call(staff, "POST", `${path}/messages`, {
        content: "It ships today.",
        translate: true,
      }),
      201,
    );
    expect(sent.content).toBe("It ships today.");
    const rows = await db
      .select()
      .from(messageTranslation)
      .where(eq(messageTranslation.messageId, sent.id));
    expect(rows).toEqual([]);
  });

  it("tells the customer's language from their text, not media placeholders or short replies", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "أين طلبي؟" },
      { senderType: "visitor", content: "ok" },
      {
        senderType: "visitor",
        content: "[image]",
        metadata: { channel: "whatsapp", type: "image" },
      },
      {
        senderType: "visitor",
        content: "[reaction] 👍",
        metadata: { channel: "whatsapp", type: "reaction", emoji: "👍" },
      },
      { senderType: "visitor", content: "12345 👍" },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    fake.calls.length = 0;
    const { message: sent } = await json<{ message: { content: string } }>(
      call(staff, "POST", `${path}/messages`, {
        content: "It ships today.",
        translate: true,
      }),
      201,
    );
    // Detected from the Arabic text (one call), then translated into it.
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]!.prompt).toContain("أين طلبي؟");
    expect(fake.calls[1]!.system).toContain('language code "ar"');
    expect(sent.content).toBe("[ar] IT SHIPS TODAY.");

    // Once the thread is translated ("ok" and "[image]" read as English),
    // they still do not outweigh the customer's text.
    await json(
      call(staff, "POST", `${path}/translations`, {
        messageIds: thread.messageIds,
      }),
      200,
    );
    fake.calls.length = 0;
    const { message: again } = await json<{ message: { content: string } }>(
      call(staff, "POST", `${path}/messages`, {
        content: "Anything else?",
        translate: true,
      }),
      201,
    );
    expect(fake.calls).toHaveLength(1);
    expect(again.content).toBe("[ar] ANYTHING ELSE?");
  });

  it("does not guess the customer's language from media or emoji alone", async () => {
    const thread = await seedThread(orgA, [
      {
        senderType: "visitor",
        content: "[image]",
        metadata: { channel: "whatsapp", type: "image" },
      },
      { senderType: "visitor", content: "👍" },
    ]);
    fake.calls.length = 0;
    const unknown = await json<{ code: string }>(
      call(
        staff,
        "POST",
        `${inbox(orgA)}/conversations/${thread.conversationId}/messages`,
        { content: "Hello", translate: true },
      ),
      409,
    );
    expect(unknown.code).toBe("translation.customer_language_unknown");
    expect(fake.calls).toHaveLength(0);
  });

  it("translates long customer messages in full, piece by piece", async () => {
    expect(LONG_MESSAGE.length).toBeGreaterThan(4096);
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: LONG_MESSAGE },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    const before = (await costEvents(orgA)).length;
    fake.calls.length = 0;
    const body = await json<{
      translations: Translation[];
      failedMessageIds: string[];
    }>(
      call(staff, "POST", `${path}/translations`, {
        messageIds: thread.messageIds,
      }),
      200,
    );
    expect(body.failedMessageIds).toEqual([]);
    expect(body.translations).toEqual([
      expect.objectContaining({
        messageLanguage: "ar",
        content: PARAGRAPHS.map((p) => `[en] ${p}`).join("\n\n"),
      }),
    ]);
    // One billed call per piece, each no longer than one call takes.
    expect(fake.calls).toHaveLength(PARAGRAPHS.length);
    for (const { prompt } of fake.calls) {
      expect(prompt.length).toBeLessThanOrEqual(
        TRANSLATION_CHUNK_CHARS + "<text>\n\n</text>".length,
      );
    }
    expect(await costEvents(orgA)).toHaveLength(before + PARAGRAPHS.length);

    // Its language is known now: a reply costs one call.
    fake.calls.length = 0;
    const { message: sent } = await json<{ message: { content: string } }>(
      call(staff, "POST", `${path}/messages`, {
        content: "We are on it.",
        translate: true,
      }),
      201,
    );
    expect(fake.calls).toHaveLength(1);
    expect(sent.content).toBe("[ar] WE ARE ON IT.");
  });

  it("tells the language of a long latest message from its first piece", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: LONG_MESSAGE },
    ]);
    fake.calls.length = 0;
    const { message: sent } = await json<{ message: { content: string } }>(
      call(
        staff,
        "POST",
        `${inbox(orgA)}/conversations/${thread.conversationId}/messages`,
        { content: "We are on it.", translate: true },
      ),
      201,
    );
    expect(sent.content).toBe("[ar] WE ARE ON IT.");
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]!.prompt).toContain(PARAGRAPHS[0]);
    expect(fake.calls[0]!.prompt).not.toContain(PARAGRAPHS[1]);
    // A sample is not the message's translation: nothing is stored for it.
    expect(
      await db
        .select()
        .from(messageTranslation)
        .where(eq(messageTranslation.messageId, thread.messageIds[0]!)),
    ).toEqual([]);
  });

  it("falls back to an earlier known language when the latest message cannot be read", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "هل يصل الطلب اليوم؟" },
      { senderType: "visitor", content: "رقم التتبع لا يعمل ###" },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    await json(
      call(staff, "POST", `${path}/translations`, {
        messageIds: [thread.messageIds[0]],
      }),
      200,
    );
    fake.failOn = "###";
    fake.calls.length = 0;
    try {
      const { message: sent } = await json<{ message: { content: string } }>(
        call(staff, "POST", `${path}/messages`, {
          content: "Let me check.",
          translate: true,
        }),
        201,
      );
      expect(sent.content).toBe("[ar] LET ME CHECK.");
      // The latest message was tried once (and failed), then the reply.
      expect(fake.calls).toHaveLength(2);
      expect(fake.calls[0]!.prompt).toContain("###");
    } finally {
      fake.failOn = null;
    }
  });

  it("refuses a translated reply the inbox would refuse before calling the model", async () => {
    const thread = await seedThread(
      orgA,
      [{ senderType: "visitor", content: "مرحبا، هل أنتم هنا؟" }],
      "active",
    );
    fake.calls.length = 0;
    const before = (await costEvents(orgA)).length;
    const refused = await json<{ code: string }>(
      call(
        staff,
        "POST",
        `${inbox(orgA)}/conversations/${thread.conversationId}/messages`,
        { content: "Yes, how can I help?", translate: true },
      ),
      409,
    );
    expect(refused.code).toBe("conversation.not_human_handled");
    expect(fake.calls).toHaveLength(0);
    expect(await costEvents(orgA)).toHaveLength(before);
  });

  it("refuses a translated reply on a Chatwoot conversation before calling the model", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "مرحبا، هل أنتم هنا؟" },
    ]);
    await db
      .update(conversation)
      .set({ channel: "chatwoot" })
      .where(eq(conversation.id, thread.conversationId));
    fake.calls.length = 0;
    const before = (await costEvents(orgA)).length;
    const refused = await json<{ code: string }>(
      call(
        staff,
        "POST",
        `${inbox(orgA)}/conversations/${thread.conversationId}/messages`,
        { content: "Yes, how can I help?", translate: true },
      ),
      409,
    );
    expect(refused.code).toBe("conversation.chatwoot_managed");
    expect(fake.calls).toHaveLength(0);
    expect(await costEvents(orgA)).toHaveLength(before);
  });

  it("refuses a translated reply on a child ticket (issue #518) before calling the model", async () => {
    const parent = await seedThread(orgA, [
      { senderType: "visitor", content: "مرحبا" },
    ]);
    const child = await seedThread(orgA, [
      { senderType: "visitor", content: "مرحبا، هل أنتم هنا؟" },
    ]);
    await db
      .update(conversation)
      .set({ parentConversationId: parent.conversationId })
      .where(eq(conversation.id, child.conversationId));
    fake.calls.length = 0;
    const before = (await costEvents(orgA)).length;
    const refused = await json<{ code: string }>(
      call(
        staff,
        "POST",
        `${inbox(orgA)}/conversations/${child.conversationId}/messages`,
        { content: "Yes, how can I help?", translate: true },
      ),
      409,
    );
    expect(refused.code).toBe("conversation.child_ticket");
    expect(fake.calls).toHaveLength(0);
    expect(await costEvents(orgA)).toHaveLength(before);
  });

  it("translates a merged thread (issue #518): the merged-in customer messages too", async () => {
    const target = await seedThread(orgA, [
      { senderType: "agent", content: "Hello" },
    ]);
    const source = await seedThread(orgA, [
      { senderType: "visitor", content: "أين طلبي رقم ٤٥؟" },
    ]);
    await db
      .update(conversation)
      .set({ mergedIntoId: target.conversationId, status: "closed" })
      .where(eq(conversation.id, source.conversationId));
    const path = `${inbox(orgA)}/conversations/${target.conversationId}`;
    fake.calls.length = 0;

    const body = await json<{
      translations: (Translation & { messageId: string })[];
    }>(
      call(staff, "POST", `${path}/translations`, {
        messageIds: source.messageIds,
      }),
      200,
    );
    expect(body.translations.map((t) => t.messageId)).toEqual(
      source.messageIds,
    );
    const shown = await threadMessages(staff, orgA, target.conversationId);
    expect(
      shown.find((m) => m.id === source.messageIds[0])?.translation,
    ).toMatchObject({ language: "en", content: "[en] أين طلبي رقم ٤٥؟" });

    // The customer wrote only before the merge: their language still counts.
    fake.calls.length = 0;
    const { message: sent } = await json<{ message: { content: string } }>(
      call(staff, "POST", `${path}/messages`, {
        content: "It ships today.",
        translate: true,
      }),
      201,
    );
    // Known from the merged-in message: only the reply is a model call.
    expect(sent.content).toBe("[ar] IT SHIPS TODAY.");
    expect(fake.calls).toHaveLength(1);
  });

  it("checks a translated reply for a reply collision (issue #517) before calling the model", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "هل يمكنني تغيير العنوان؟" },
    ]);
    // A teammate answered after the message the sender had seen.
    await db.insert(message).values({
      conversationId: thread.conversationId,
      senderType: "human",
      senderRef: owner.id,
      content: "Yes, send us the new address.",
      createdAt: new Date(Date.UTC(2030, 0, 1, 1, 0)),
    });
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}/messages`;
    const reply = {
      content: "Sure, which address?",
      translate: true,
      seenThroughMessageId: thread.messageIds[0],
    };
    fake.calls.length = 0;
    const before = (await costEvents(orgA)).length;

    const refused = await json<{ code: string }>(
      call(staff, "POST", path, reply),
      409,
    );
    expect(refused.code).toBe("inbox.reply_collision");
    expect(fake.calls).toHaveLength(0);
    expect(await costEvents(orgA)).toHaveLength(before);

    // "Send anyway": the reply goes out in the customer's language.
    const { message: sent } = await json<{ message: { content: string } }>(
      call(staff, "POST", path, { ...reply, acceptCollision: true }),
      201,
    );
    expect(sent.content).toBe("[ar] SURE, WHICH ADDRESS?");
  });

  it("needs a staff language, and refuses a reply when the customer's language is unknown", async () => {
    await json(setLanguage(owner, orgA, null), 200);
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "مرحبا" },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    const noLanguage = await json<{ code: string }>(
      call(owner, "POST", `${path}/translations`, {
        messageIds: thread.messageIds,
      }),
      409,
    );
    expect(noLanguage.code).toBe("translation.no_language");

    const empty = await seedThread(orgA, []);
    const unknown = await json<{ code: string }>(
      call(
        staff,
        "POST",
        `${inbox(orgA)}/conversations/${empty.conversationId}/messages`,
        { content: "Hello", translate: true },
      ),
      409,
    );
    expect(unknown.code).toBe("translation.customer_language_unknown");
    const stored = await db
      .select()
      .from(message)
      .where(eq(message.conversationId, empty.conversationId));
    expect(stored).toEqual([]);
  });

  it("bills a failed translation and reports it without storing one", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "مساء الخير" },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    const before = (await costEvents(orgA)).length;
    fake.fail = true;
    try {
      const body = await json<{
        translations: unknown[];
        failedMessageIds: string[];
      }>(
        call(staff, "POST", `${path}/translations`, {
          messageIds: thread.messageIds,
        }),
        200,
      );
      expect(body).toEqual({
        translations: [],
        failedMessageIds: thread.messageIds,
      });
      const events = await costEvents(orgA);
      expect(events).toHaveLength(before + 1);
      expect(events.at(-1)).toMatchObject({
        status: "errored",
        completionTokens: 0,
      });
      expect(events.at(-1)!.promptTokens).toBeGreaterThan(0);

      const failedReply = await json<{ code: string }>(
        call(staff, "POST", `${path}/messages`, {
          content: "Good evening",
          translate: true,
        }),
        502,
      );
      expect(failedReply.code).toBe("translation.failed");
    } finally {
      fake.fail = false;
    }
    expect(
      await db
        .select()
        .from(messageTranslation)
        .where(eq(messageTranslation.conversationId, thread.conversationId)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(message)
        .where(
          and(
            eq(message.conversationId, thread.conversationId),
            eq(message.senderType, "human"),
          ),
        ),
    ).toEqual([]);
  });

  it("stops at the workspace spend cap before calling the model", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "شكرا" },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    await db
      .insert(workspaceAbuseConfig)
      .values({ workspaceId: orgA, monthlySpendCapUsd: "0" })
      .onConflictDoUpdate({
        target: workspaceAbuseConfig.workspaceId,
        set: { monthlySpendCapUsd: "0" },
      });
    fake.calls.length = 0;
    try {
      const capped = await json<{ code: string }>(
        call(staff, "POST", `${path}/translations`, {
          messageIds: thread.messageIds,
        }),
        429,
      );
      expect(capped.code).toBe("abuse.spend_cap_exceeded");
      const reply = await json<{ code: string }>(
        call(staff, "POST", `${path}/messages`, {
          content: "Welcome",
          translate: true,
        }),
        429,
      );
      expect(reply.code).toBe("abuse.spend_cap_exceeded");
      expect(fake.calls).toHaveLength(0);
    } finally {
      await db
        .delete(workspaceAbuseConfig)
        .where(eq(workspaceAbuseConfig.workspaceId, orgA));
    }
  });

  it("keeps translating once the monthly conversation quota is used (issue #71)", async () => {
    const thread = await seedThread(orgA, [
      { senderType: "visitor", content: "شكرا جزيلا" },
    ]);
    const path = `${inbox(orgA)}/conversations/${thread.conversationId}`;
    // Free limits (no trial): 50 AI-answered conversations this month, each
    // one credit, which stays under the 100-credit ceiling.
    const [workspace] = await db
      .select({ trialEndsAt: organization.trialEndsAt })
      .from(organization)
      .where(eq(organization.id, orgA));
    const trialEndsAt = workspace?.trialEndsAt ?? null;
    await db
      .update(organization)
      .set({ trialEndsAt: null })
      .where(eq(organization.id, orgA));
    const answered = await db
      .insert(conversation)
      .values(
        Array.from({ length: 50 }, (_, i) => ({
          workspaceId: orgA,
          agentId: agentA,
          visitorId: `quota-${i}-${RUN_ID}`,
          channel: "widget" as const,
        })),
      )
      .returning({ id: conversation.id });
    await db.insert(message).values(
      answered.map(({ id }) => ({
        conversationId: id,
        senderType: "agent" as const,
        content: "AI answer",
        metadata: { creditMultiplier: 1 },
      })),
    );
    fake.calls.length = 0;
    try {
      await json(
        call(staff, "POST", `${path}/translations`, {
          messageIds: thread.messageIds,
        }),
        200,
      );
      expect(fake.calls).toHaveLength(1);
    } finally {
      await db.delete(conversation).where(
        inArray(
          conversation.id,
          answered.map(({ id }) => id),
        ),
      );
      await db
        .update(organization)
        .set({ trialEndsAt })
        .where(eq(organization.id, orgA));
    }
  });

  it("is unavailable without a live model provider", async () => {
    fake.offline = true;
    try {
      const thread = await seedThread(orgA, [
        { senderType: "visitor", content: "مرحبا" },
      ]);
      expect(
        await json(call(staff, "GET", `${inbox(orgA)}/translation`), 200),
      ).toMatchObject({ available: false });
      const res = await json<{ code: string }>(
        call(
          staff,
          "POST",
          `${inbox(orgA)}/conversations/${thread.conversationId}/translations`,
          { messageIds: thread.messageIds },
        ),
        503,
      );
      expect(res.code).toBe("translation.unavailable");
    } finally {
      fake.offline = false;
    }
  });

  it("keeps every translation route inside its workspace", async () => {
    await json(setEnabled(ownerB, orgB, true), 200);
    await json(setLanguage(ownerB, orgB, "en"), 200);
    const threadA = await seedThread(orgA, [
      { senderType: "visitor", content: "سر" },
    ]);
    const threadB = await seedThread(orgB, [
      { senderType: "visitor", content: "مرحبا" },
    ]);

    // Not a member of A.
    for (const [method, path, body] of [
      ["GET", "/translation"],
      ["PUT", "/translation", { enabled: false }],
      ["PUT", "/translation/language", { language: "ar" }],
      [
        "POST",
        `/conversations/${threadA.conversationId}/translations`,
        { messageIds: threadA.messageIds },
      ],
    ] as const) {
      const res = await call(ownerB, method, `${inbox(orgA)}${path}`, body);
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }

    fake.calls.length = 0;
    // A's conversation through B: not found.
    await json(
      call(
        ownerB,
        "POST",
        `${inbox(orgB)}/conversations/${threadA.conversationId}/translations`,
        { messageIds: threadA.messageIds },
      ),
      404,
    );
    // A's message ids on B's conversation: ignored, never translated.
    expect(
      await json(
        call(
          ownerB,
          "POST",
          `${inbox(orgB)}/conversations/${threadB.conversationId}/translations`,
          { messageIds: threadA.messageIds },
        ),
        200,
      ),
    ).toEqual({ translations: [], failedMessageIds: [] });
    expect(fake.calls).toHaveLength(0);

    // B's own message: billed to B, not A.
    const beforeA = (await costEvents(orgA)).length;
    await json(
      call(
        ownerB,
        "POST",
        `${inbox(orgB)}/conversations/${threadB.conversationId}/translations`,
        { messageIds: threadB.messageIds },
      ),
      200,
    );
    expect(await costEvents(orgB)).toHaveLength(1);
    expect(await costEvents(orgA)).toHaveLength(beforeA);

    // A's settings never changed through B.
    expect(
      await json(call(staff, "GET", `${inbox(orgA)}/translation`), 200),
    ).toMatchObject({ enabled: true, language: "en" });
  });
});

describe("translation reply parsing", () => {
  it("reads the model's JSON, with or without text around it", () => {
    expect(
      parseTranslationReply(
        'Sure:\n```json\n{"sourceLanguage":"ar-SA","translation":" Hello "}\n```',
      ),
    ).toEqual({ translation: "Hello", sourceLanguage: "ar" });
    expect(
      parseTranslationReply('{"sourceLanguage":"??","translation":"Hi"}'),
    ).toEqual({ translation: "Hi", sourceLanguage: null });
  });

  it("refuses replies that are not a usable translation", () => {
    for (const raw of [
      "Hello",
      "{not json}",
      '{"sourceLanguage":"en"}',
      '{"translation":"   "}',
    ]) {
      expect(parseTranslationReply(raw)).toBeNull();
    }
  });

  it("caps a translation only at the limit given (a channel's)", () => {
    const long = JSON.stringify({ translation: "x".repeat(4097) });
    expect(parseTranslationReply(long, 4096)).toBeNull();
    expect(parseTranslationReply(long)?.translation).toHaveLength(4097);
  });

  it("keeps only ISO language codes", () => {
    expect(normalizeLanguage(" EN_us ")).toBe("en");
    expect(normalizeLanguage("fil")).toBe("fil");
    expect(normalizeLanguage("Arabic")).toBeNull();
    expect(normalizeLanguage(null)).toBeNull();
  });
});

function rejoin(pieces: { text: string; separator: string }[]) {
  return pieces.map((piece) => piece.text + piece.separator).join("");
}

describe("splitting long messages", () => {
  it("keeps a short message whole", () => {
    expect(splitForTranslation("  Hello there  ")).toEqual([
      { text: "Hello there", separator: "" },
    ]);
  });

  it("cuts at a paragraph, else a line, a sentence or a word", () => {
    expect(splitForTranslation("aaaa bbbb\n\ncccc dddd", 12)).toEqual([
      { text: "aaaa bbbb", separator: "\n\n" },
      { text: "cccc dddd", separator: "" },
    ]);
    expect(splitForTranslation("aaaa bbbb\ncccc dddd", 12)).toEqual([
      { text: "aaaa bbbb", separator: "\n" },
      { text: "cccc dddd", separator: "" },
    ]);
    expect(splitForTranslation("One two. Three four five", 12)).toEqual([
      { text: "One two.", separator: " " },
      { text: "Three four", separator: " " },
      { text: "five", separator: "" },
    ]);
  });

  it("keeps every piece within one call and loses nothing", () => {
    const pieces = splitForTranslation(LONG_MESSAGE);
    expect(pieces.map((piece) => piece.text)).toEqual(PARAGRAPHS);
    for (const piece of pieces) {
      expect(piece.text.length).toBeLessThanOrEqual(TRANSLATION_CHUNK_CHARS);
    }
    expect(rejoin(pieces)).toBe(LONG_MESSAGE);

    const words = "word ".repeat(2000).trim();
    const cut = splitForTranslation(words);
    expect(cut.length).toBeGreaterThan(1);
    expect(rejoin(cut)).toBe(words);
  });

  it("cuts text without breaks between characters, not inside an emoji", () => {
    const emoji = "😀".repeat(5);
    const pieces = splitForTranslation(emoji, 3);
    expect(pieces.map((piece) => piece.text)).toEqual(Array(5).fill("😀"));
    expect(rejoin(pieces)).toBe(emoji);
  });

  it("counts no letters in media placeholders, emoji or numbers", () => {
    expect(
      languageLetters("[image]", { channel: "whatsapp", type: "image" }),
    ).toBe(0);
    expect(languageLetters("[reaction] 👍", { type: "reaction" })).toBe(0);
    expect(
      languageLetters("[location] Cairo Tower", { type: "location" }),
    ).toBe(0);
    expect(languageLetters("👍 #12345", null)).toBe(0);
    expect(languageLetters("ok", null)).toBe(2);
    expect(languageLetters("أين طلبي؟", null)).toBe(7);
    // A caption is the customer's own text.
    expect(languageLetters("صورة المنتج", { type: "image" })).toBe(10);
  });
});
