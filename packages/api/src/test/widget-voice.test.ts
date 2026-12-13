/**
 * Issue #527: web calls from the chat widget. Real HTTP through Hono with
 * FAKE speech-to-text and text-to-speech (no speech provider is reached);
 * the model gateway and retrieval are mocked (no AI calls). A call turn is
 * transcribe → normal widget chat turn → speak the stored reply.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  organization,
  user,
  voiceCall,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  createFakeSpeechToText,
  createFakeTextToSpeech,
  fakeAudio,
} from "../modules/voice/fake";
import { setVoiceProviders } from "../modules/voice/providers";

const AI_TEXT = "We open at **9** in the morning.";

/** Every model prompt (system + messages), newest last. */
const prompts: string[] = [];

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () =>
      actual.createVercelModelGateway(
        () =>
          new MockLanguageModelV4({
            doStream: async ({ prompt }) => {
              prompts.push(JSON.stringify(prompt));
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "text-start" as const, id: "t1" },
                    { type: "text-delta" as const, id: "t1", delta: AI_TEXT },
                    { type: "text-end" as const, id: "t1" },
                    {
                      type: "finish" as const,
                      finishReason: {
                        unified: "stop" as const,
                        raw: undefined,
                      },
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
          content: "Opening hours: 9 to 5.",
          sourceId: "src-fake",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.voice-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

const fakeProviders = () => ({
  stt: createFakeSpeechToText(),
  tts: createFakeTextToSpeech(),
});

describe("web call from the widget (issue #527)", () => {
  let agentId = "";
  let workspaceId = "";
  const api = () => `${ORIGIN}/api/widget/${agentId}`;

  function transcribe(
    audio: Uint8Array,
    opts: {
      lang?: string;
      conversationId?: string;
      token?: string;
      type?: string;
    } = {},
  ) {
    const query = new URLSearchParams({ lang: opts.lang ?? "ar" });
    if (opts.conversationId) query.set("conversationId", opts.conversationId);
    return appRouter.request(`${api()}/voice/transcribe?${query}`, {
      method: "POST",
      headers: {
        origin: SITE,
        "content-type": opts.type ?? "audio/webm;codecs=opus",
        ...(opts.token ? { "x-visitor-token": opts.token } : {}),
      },
      body: audio.slice(),
    });
  }

  function speech(
    conversationId: string,
    messageId: string,
    token: string,
    lang = "ar",
  ) {
    return appRouter.request(
      `${api()}/conversations/${conversationId}/messages/${messageId}/speech?lang=${lang}`,
      { method: "POST", headers: { origin: SITE, "x-visitor-token": token } },
    );
  }

  async function config() {
    const res = await appRouter.request(`${api()}/config`, {
      headers: { origin: SITE },
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { agent: { voice: boolean } }).agent;
  }

  /** Sends `text` as a widget chat turn, then reads the stored messages. */
  async function chatTurn(text: string) {
    const res = await appRouter.request(`${api()}/chat/stream`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: SITE },
      body: JSON.stringify({
        visitorId: `voice-visitor-${RUN_ID}`,
        channel: "widget",
        messages: [{ role: "user", content: text }],
      }),
    });
    expect(res.status).toBe(200);
    await res.text();
    const conversationId = res.headers.get("X-Conversation-Id") ?? "";
    const token = res.headers.get("X-Visitor-Token") ?? "";
    // The reply is stored once the stream finishes.
    const messages = await vi.waitFor(
      async () => {
        const read = await appRouter.request(
          `${api()}/conversations/${conversationId}/messages`,
          { headers: { origin: SITE, "x-visitor-token": token } },
        );
        expect(read.status).toBe(200);
        const body = (await read.json()) as {
          messages: Array<{ id: string; senderType: string; content: string }>;
        };
        expect(body.messages.some((m) => m.senderType === "agent")).toBe(true);
        return body.messages;
      },
      { timeout: 5000 },
    );
    return { conversationId, token, messages };
  }

  beforeAll(async () => {
    const email = `widget-voice-${RUN_ID}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "Voice Owner" },
    });
    userIds.push(signUp.user.id);
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, signUp.user.id));
    const org = await auth.api.createOrganization({
      body: {
        name: `Widget Voice ${RUN_ID}`,
        slug: `widget-voice-${RUN_ID}`,
        userId: signUp.user.id,
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    orgIds.push(org.id);
    workspaceId = org.id;
    const [created] = await db
      .insert(agent)
      .values({
        workspaceId: org.id,
        name: "Voice",
        slug: `widget-voice-${RUN_ID}`,
        status: "active",
      })
      .returning();
    if (!created) throw new Error("agent insert failed");
    agentId = created.id;
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(SITE).host });
  }, 30_000);

  afterAll(async () => {
    setVoiceProviders(null);
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  }, 30_000);

  it("hides the call button and refuses calls while no speech provider is set", async () => {
    setVoiceProviders(null);
    expect((await config()).voice).toBe(false);
    const res = await transcribe(fakeAudio("hello"));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe(
      "voice.unavailable",
    );
  });

  it("runs a call turn: same grounded agent as chat, reply spoken in the widget language", async () => {
    setVoiceProviders(fakeProviders());
    expect((await config()).voice).toBe(true);
    prompts.length = 0;

    const heard = await transcribe(fakeAudio("متى تفتحون؟"));
    expect(heard.status).toBe(200);
    const { text } = (await heard.json()) as { text: string };
    expect(text).toBe("متى تفتحون؟");

    const turn = await chatTurn(text);
    // The knowledge base grounded the answer, like a typed message.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Opening hours");
    const reply = turn.messages.find((m) => m.senderType === "agent");
    expect(reply?.content).toBe(AI_TEXT);

    const spoken = await speech(turn.conversationId, reply!.id, turn.token);
    expect(spoken.status).toBe(200);
    expect(spoken.headers.get("content-type")).toBe("audio/mpeg");
    // Read aloud without markdown or citation marks.
    expect(await spoken.text()).toBe(
      ["We", "open", "at", "9", "in", "the", "morning."]
        .map((w) => `ar-SA:${w}`)
        .join(""),
    );

    // Later turns carry the conversation and speak in English when asked.
    const next = await transcribe(fakeAudio("Thanks"), {
      lang: "en",
      conversationId: turn.conversationId,
      token: turn.token,
    });
    expect(next.status).toBe(200);
    const english = await speech(
      turn.conversationId,
      reply!.id,
      turn.token,
      "en",
    );
    expect(await english.text()).toMatch(/^en-US:We/);
  });

  it("speaks only the conversation's own replies, for its visitor", async () => {
    setVoiceProviders(fakeProviders());
    const turn = await chatTurn("When are you open?");
    const visitorMsg = turn.messages.find((m) => m.senderType === "visitor");
    const reply = turn.messages.find((m) => m.senderType === "agent");

    // A visitor's own text is never synthesized (no free text-to-speech).
    const own = await speech(turn.conversationId, visitorMsg!.id, turn.token);
    expect(own.status).toBe(404);
    // Another conversation's token is refused.
    const other = await chatTurn("Hi");
    const foreign = await speech(turn.conversationId, reply!.id, other.token);
    expect(foreign.status).toBe(401);
    const badToken = await transcribe(fakeAudio("hi"), {
      conversationId: turn.conversationId,
      token: other.token,
    });
    expect(badToken.status).toBe(401);
  });

  it("refuses empty, oversized and non-audio recordings", async () => {
    setVoiceProviders(fakeProviders());
    expect((await transcribe(new Uint8Array(0))).status).toBe(422);
    const big = await transcribe(new Uint8Array(512 * 1024 + 1));
    expect(big.status).toBe(413);
    const text = await transcribe(fakeAudio("hi"), { type: "text/plain" });
    expect(text.status).toBe(415);
  });

  it("stops offering calls once the plan's call minutes are used up", async () => {
    setVoiceProviders(fakeProviders());
    // Phone calls this month used every minute (one shared budget).
    await db.insert(voiceCall).values({
      workspaceId,
      provider: "sip",
      providerCallId: `used-${RUN_ID}`,
      fromNumber: "+966500000001",
      toNumber: "+966110000001",
      status: "completed",
      billedMinutes: 1_000,
    });
    expect((await config()).voice).toBe(false);
    const res = await transcribe(fakeAudio("hello"));
    expect(res.status).toBe(503);
  });
});
