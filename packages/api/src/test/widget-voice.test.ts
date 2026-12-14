/**
 * Issue #527: web calls from the chat widget. Real HTTP through Hono with
 * FAKE speech-to-text and text-to-speech (no speech provider is reached);
 * the model gateway and retrieval are mocked (no AI calls). A call turn is
 * transcribe → normal widget chat turn → speak the stored reply.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  message,
  organization,
  user,
  voiceCall,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  setRateLimitStoreForTest,
  setTrustedProxyProviderForTest,
} from "../modules/abuse/rate-limiter";
import {
  createFakeSpeechToText,
  createFakeTextToSpeech,
  fakeAudio,
} from "../modules/voice/fake";
import { getVoiceMinuteQuota } from "../modules/voice/metering";
import { setVoiceProviders } from "../modules/voice/providers";
import {
  reserveVisitorCallMinutes,
  visitorDailyCallMinutes,
} from "../modules/voice/visitor-cap";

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

/** A widget call id: 32 random hex characters. */
const newCallId = () => crypto.randomUUID().replaceAll("-", "");

const fakeProviders = () => ({
  stt: createFakeSpeechToText(),
  tts: createFakeTextToSpeech(),
});

/** The `voice_call` row of web call `callId`. */
async function callRow(callId: string) {
  const [row] = await db
    .select()
    .from(voiceCall)
    .where(
      and(eq(voiceCall.provider, "web"), eq(voiceCall.providerCallId, callId)),
    );
  return row;
}

describe("web call from the widget (issue #527)", () => {
  let agentId = "";
  let workspaceId = "";
  const api = () => `${ORIGIN}/api/widget/${agentId}`;
  /** The call the helpers' turns belong to, unless one is passed. */
  const defaultCallId = newCallId();

  function transcribe(
    audio: Uint8Array,
    opts: {
      lang?: string;
      conversationId?: string;
      token?: string;
      type?: string;
      callId?: string | null;
      ip?: string;
      origin?: string;
    } = {},
  ) {
    const query = new URLSearchParams({ lang: opts.lang ?? "ar" });
    const callId = opts.callId === undefined ? defaultCallId : opts.callId;
    if (callId) query.set("callId", callId);
    if (opts.conversationId) query.set("conversationId", opts.conversationId);
    return appRouter.request(`${api()}/voice/transcribe?${query}`, {
      method: "POST",
      headers: {
        origin: opts.origin ?? SITE,
        "content-type": opts.type ?? "audio/webm;codecs=opus",
        ...(opts.token ? { "x-visitor-token": opts.token } : {}),
        ...(opts.ip ? { "x-forwarded-for": opts.ip } : {}),
      },
      body: audio.slice(),
    });
  }

  function speech(
    conversationId: string,
    messageId: string,
    token: string,
    lang = "ar",
    callId = defaultCallId,
  ) {
    return appRouter.request(
      `${api()}/conversations/${conversationId}/messages/${messageId}/speech?lang=${lang}&callId=${callId}`,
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

  function endCall(callId: string) {
    return appRouter.request(`${api()}/voice/calls/${callId}/end`, {
      method: "POST",
      headers: { origin: SITE },
    });
  }

  it("bills a web call's minutes like a phone call, in its thread (#755)", async () => {
    setVoiceProviders(fakeProviders());
    expect((await transcribe(fakeAudio("hi"), { callId: null })).status).toBe(
      400,
    );
    const callId = newCallId();
    expect((await transcribe(fakeAudio("hi"), { callId })).status).toBe(200);
    const answered = await callRow(callId);
    // A small first reservation: an abusive call holds little budget.
    expect(answered).toMatchObject({
      workspaceId,
      status: "in_progress",
      allowedMinutes: 2,
      conversationId: null,
    });

    // The spoken reply joins the call to its conversation.
    const turn = await chatTurn("When are you open?");
    const reply = turn.messages.find((m) => m.senderType === "agent");
    const spoken = await speech(
      turn.conversationId,
      reply!.id,
      turn.token,
      "ar",
      callId,
    );
    expect(spoken.status).toBe(200);
    expect((await callRow(callId))?.conversationId).toBe(turn.conversationId);

    // 90 s in, a turn tops the reservation up before it runs out.
    await db
      .update(voiceCall)
      .set({ answeredAt: new Date(Date.now() - 90_000) })
      .where(eq(voiceCall.id, answered!.id));
    expect((await transcribe(fakeAudio("hi"), { callId })).status).toBe(200);
    expect((await callRow(callId))?.allowedMinutes).toBe(4);

    // Hanging up bills 2 minutes and notes it in the thread.
    const ended = await endCall(callId);
    expect(await ended.json()).toEqual({ ended: true });
    expect(await callRow(callId)).toMatchObject({
      status: "completed",
      billedMinutes: 2,
    });
    const notes = await db
      .select({ content: message.content })
      .from(message)
      .where(
        and(
          eq(message.conversationId, turn.conversationId),
          eq(message.senderType, "system"),
        ),
      );
    expect(notes.map((n) => n.content)).toContainEqual(
      expect.stringMatching(/^Call ended after 1:3\d\.$/),
    );

    expect(await (await endCall(callId)).json()).toEqual({ ended: false });
    expect((await transcribe(fakeAudio("hi"), { callId })).status).toBe(409);
  });

  it("never bills a hang-up past the call's reservation", async () => {
    setVoiceProviders(fakeProviders());
    const stuck = newCallId();
    await transcribe(fakeAudio("hi"), { callId: stuck });
    const row = await callRow(stuck);
    // The page hid 10 minutes after the last top-up (2 minutes reserved).
    await db
      .update(voiceCall)
      .set({ answeredAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(voiceCall.id, row!.id));
    await endCall(stuck);
    expect(await callRow(stuck)).toMatchObject({
      status: "completed",
      billedMinutes: 2,
    });
  });

  it("bills a late hang-up like an abandoned call: last turn plus a minute", async () => {
    setVoiceProviders(fakeProviders());
    const late = newCallId();
    await transcribe(fakeAudio("hi"), { callId: late });
    const row = await callRow(late);
    // Topped up to 4 minutes at its last turn, 1:30 in; the hang-up beacon
    // arrives long after.
    const answeredAt = new Date(Date.now() - 20 * 60_000);
    await db
      .update(voiceCall)
      .set({
        answeredAt,
        allowedMinutes: 4,
        updatedAt: new Date(answeredAt.getTime() + 90_000),
      })
      .where(eq(voiceCall.id, row!.id));
    await endCall(late);
    expect(await callRow(late)).toMatchObject({
      status: "completed",
      durationSeconds: 150,
      billedMinutes: 3,
    });
  });

  it("holds and bills an abandoned call only to its last turn plus a minute", async () => {
    setVoiceProviders(fakeProviders());
    const gone = newCallId();
    await transcribe(fakeAudio("hi"), { callId: gone });
    const before = await getVoiceMinuteQuota(workspaceId);
    const left = await callRow(gone);
    const lastTurn = new Date(Date.now() - 10 * 60_000);
    await db
      .update(voiceCall)
      .set({
        answeredAt: new Date(lastTurn.getTime() - 30_000),
        updatedAt: lastTurn,
        allowedMinutes: 30,
      })
      .where(eq(voiceCall.id, left!.id));
    // Counted at what it used (1 + 1 tail), not its reservation, before
    // anything closes it.
    const after = await getVoiceMinuteQuota(workspaceId);
    expect(after.used - before.used).toBe(0);

    // The next web turn in the workspace closes it at its last turn + tail.
    await transcribe(fakeAudio("hi"), { callId: newCallId() });
    expect(await callRow(gone)).toMatchObject({
      status: "completed",
      endReason: "abandoned",
      durationSeconds: 90,
      billedMinutes: 2,
    });
  });

  it("caps one visitor's call minutes per day; other visitors unaffected (#762)", async () => {
    setVoiceProviders(fakeProviders());
    // Visitors are told apart by their forwarded client IP.
    setTrustedProxyProviderForTest("forwarded");
    onTestFinished(() => setTrustedProxyProviderForTest(null));
    const capped = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
    // This visitor already used today's minutes on earlier calls.
    await reserveVisitorCallMinutes({
      workspaceId,
      clientIp: capped,
      wanted: visitorDailyCallMinutes(),
      now: new Date(),
    });
    const callId = newCallId();
    const refused = await transcribe(fakeAudio("hi"), { callId, ip: capped });
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "voice.visitor_minutes_exhausted",
    );
    expect(await callRow(callId)).toBeUndefined();
    // Another visitor still gets a call.
    const other = await transcribe(fakeAudio("hi"), {
      callId: newCallId(),
      ip: "203.0.113.77",
    });
    expect(other.status).toBe(200);
  });

  it("puts every voice route behind the widget origin and rate limits (#762)", async () => {
    setVoiceProviders(fakeProviders());
    setTrustedProxyProviderForTest("forwarded");
    onTestFinished(() => setTrustedProxyProviderForTest(null));
    const ip = "192.0.2.10";
    const turn = await chatTurn("Hello");
    const reply = turn.messages.find((m) => m.senderType === "agent");
    const callId = newCallId();
    const routes = (origin: string) => [
      transcribe(fakeAudio("hi"), { callId, origin, ip }),
      transcribe(fakeAudio("hi"), {
        callId,
        origin,
        ip,
        conversationId: turn.conversationId,
        token: turn.token,
      }),
      appRouter.request(
        `${api()}/conversations/${turn.conversationId}/messages/${reply!.id}/speech?callId=${callId}`,
        {
          method: "POST",
          headers: {
            origin,
            "x-visitor-token": turn.token,
            "x-forwarded-for": ip,
          },
        },
      ),
      appRouter.request(`${api()}/voice/calls/${callId}/end`, {
        method: "POST",
        headers: { origin, "x-forwarded-for": ip },
      }),
    ];
    for (const res of await Promise.all(
      routes("https://evil.example.com").map(async (r) => r),
    )) {
      expect(res.status).toBe(403);
    }
    setRateLimitStoreForTest({
      consume: async () => ({
        allowed: false,
        exceeded: {
          scope: "ip",
          limit: 1,
          remaining: 0,
          resetAtMs: Date.now() + 60_000,
          retryAfterSeconds: 60,
        },
        headers: {},
      }),
    });
    onTestFinished(() => setRateLimitStoreForTest(null));
    for (const res of await Promise.all(routes(SITE).map(async (r) => r))) {
      expect(res.status).toBe(429);
    }
    expect(await callRow(callId)).toBeUndefined();
  });

  it("stops offering calls once the plan's call minutes are used up", async () => {
    setVoiceProviders(fakeProviders());
    const live = newCallId();
    await transcribe(fakeAudio("hi"), { callId: live });
    const liveRow = await callRow(live);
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
    // A new call is refused; a live one keeps what it reserved.
    const res = await transcribe(fakeAudio("hello"), { callId: newCallId() });
    expect(res.status).toBe(503);
    expect((await transcribe(fakeAudio("hi"))).status).toBe(200);

    // A live call past its reservation, with nothing left to top up, ends.
    await db
      .update(voiceCall)
      .set({ answeredAt: new Date(Date.now() - 150_000) })
      .where(eq(voiceCall.id, liveRow!.id));
    const over = await transcribe(fakeAudio("hi"), { callId: live });
    expect(over.status).toBe(503);
    expect(((await over.json()) as { code: string }).code).toBe(
      "voice.minutes_exhausted",
    );
    expect(await callRow(live)).toMatchObject({
      status: "completed",
      endReason: "minutes_exhausted",
      billedMinutes: 2,
    });
  });
});
