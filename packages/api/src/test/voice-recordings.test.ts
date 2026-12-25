/**
 * Issue #529: call transcripts and recordings in the inbox. Calls run end to
 * end through `handleInboundCall` with FAKE speech providers, transport and
 * call recorder; object storage is an in-memory map (no S3) and the analysis
 * model is a fake (no paid provider is ever reached).
 */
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
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  conversation,
  conversationAnalysis,
  message,
  messageAttachment,
  organization,
  user,
  voiceCall,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { analyzeDueConversations } from "../modules/analysis/service";
import { sweepExpiredConversations } from "../modules/privacy/retention";
import {
  conversationStoragePrefix,
  pathsWithin,
  workspaceStoragePrefixes,
} from "../modules/privacy/storage";
import { handleInboundCall } from "../modules/voice/call";
import {
  createFakeCallTransport,
  createFakeNumberVerifier,
  createFakeSpeechToText,
  createFakeTextToSpeech,
} from "../modules/voice/fake";
import { createFakeCallRecorder } from "../modules/voice/fake-recorder";
import {
  setVoiceNumberVerifier,
  setVoiceProviders,
} from "../modules/voice/providers";
import {
  playRecordingNotice,
  RECORDING_NOTICE,
  stopRecorder,
} from "../modules/voice/recording";
import { fakeAnalysisModel } from "./fake-analysis-model";

import type { FakeCallTransport } from "../modules/voice/fake";
import type { FakeCallRecorder } from "../modules/voice/fake-recorder";

const AI_TEXT = "نفتح من 9 الصبح.";

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () => ({
      calculateCost: () => 0.001,
      streamText: async (input: {
        model: string;
        onFinish?: (event: unknown) => Promise<void>;
      }) => ({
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
      }),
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

/** In-memory object storage: path → bytes. */
const store = vi.hoisted(() => new Map<string, Uint8Array>());

vi.mock("@workspace/storage/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/storage/server")>();
  return {
    ...actual,
    getSignedUrl: async ({ path }: { path: string }) => ({
      url: `https://storage.test/get/${path}`,
    }),
    listObjects: async ({ prefix }: { prefix: string }) => ({
      paths: [...store.keys()].filter((path) => path.startsWith(prefix)),
    }),
    deleteObject: async ({ path }: { path: string }) => {
      store.delete(path);
    },
  };
});

vi.mock("../modules/voice/recording-storage", () => ({
  uploadRecording: async (path: string, _type: string, audio: Uint8Array) => {
    store.set(path, audio);
  },
}));

type Json = Record<string, unknown>;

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

async function signIn(label: string): Promise<Actor> {
  const email = `voice-rec-${label}-${RUN_ID}@example.com`;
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
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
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

const numbersPath = (orgId: string) =>
  `/api/organizations/${orgId}/channels/voice/numbers`;

function saudiNumber(): string {
  seq += 1;
  return `+9662${RUN_DIGITS}${String(seq).padStart(2, "0")}`;
}

/** Numbers on our provider account connect without a code (#751). */
const verifier = createFakeNumberVerifier();

async function connectNumber(owner: Actor, orgId: string, agentId: string) {
  const phone = saudiNumber();
  verifier.provision(phone, orgId);
  const { number } = await json<{
    number: { id: string; phoneNumber: string };
  }>(
    call(owner, "POST", numbersPath(orgId), {
      agentId,
      phoneNumber: phone,
      provider: "sip",
    }),
    201,
  );
  return number;
}

/** What the caller had heard each time playback was drained. */
const drained: string[][] = [];

/** One answered call: the caller asks once, then hangs up. */
async function runCall(
  to: string,
  options: { record?: boolean; mimeType?: string; drain?: boolean } = {},
): Promise<{
  callId: string;
  transport: FakeCallTransport;
  recorder: FakeCallRecorder | undefined;
}> {
  seq += 1;
  const transport = createFakeCallTransport();
  if (options.drain !== false) {
    // Playback confirmed: what was queued so far has been heard.
    Object.assign(transport, {
      drain: async () => {
        drained.push([...transport.played]);
      },
    });
  }
  const recorder =
    options.record === false
      ? undefined
      : createFakeCallRecorder({ transport, mimeType: options.mimeType });
  const done = handleInboundCall({
    request: {
      provider: "sip",
      providerCallId: `sip-rec-${RUN_ID}-${seq}`,
      from: "+966500000031",
      to,
    },
    transport,
    recorder,
  });
  await transport.waitForPlayed("ar-SA:مساعدتك؟");
  transport.say("متى تفتحون؟");
  await transport.waitForPlayed("ar-SA:الصبح.");
  transport.hangUpCaller();
  const outcome = await done;
  if (!outcome.answered) throw new Error("not answered");
  return { callId: outcome.callId, transport, recorder };
}

async function callRow(callId: string) {
  const [row] = await db
    .select()
    .from(voiceCall)
    .where(eq(voiceCall.id, callId));
  if (!row?.conversationId) throw new Error("call has no conversation");
  return { ...row, conversationId: row.conversationId };
}

async function recordingsOf(conversationId: string) {
  return db
    .select()
    .from(messageAttachment)
    .where(eq(messageAttachment.conversationId, conversationId));
}

describe("call transcripts and recordings (issue #529)", () => {
  let owner: Actor;
  let ownerB: Actor;
  let member: Actor;
  let orgA: string;
  let orgB: string;
  let numberA: { id: string; phoneNumber: string };
  let numberB: { id: string; phoneNumber: string };

  beforeAll(async () => {
    setVoiceNumberVerifier(verifier);
    setVoiceProviders({
      stt: createFakeSpeechToText(),
      tts: createFakeTextToSpeech({ wordDelayMs: 1 }),
    });
    owner = await signIn("owner");
    // Each workspace its own owner: a trial (with call minutes) is per owner.
    ownerB = await signIn("owner-b");
    member = await signIn("member");
    orgA = await createOrg(owner, `voice-rec-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `voice-rec-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { organizationId: orgA, userId: member.id, role: "member" },
    });
    const [agentA, agentB] = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "rec-a", status: "active" },
        { workspaceId: orgB, name: "B", slug: "rec-b", status: "active" },
      ])
      .returning();
    numberA = await connectNumber(owner, orgA, agentA!.id);
    numberB = await connectNumber(ownerB, orgB, agentB!.id);
  }, 60_000);

  afterAll(async () => {
    setVoiceProviders(null);
    setVoiceNumberVerifier(null);
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  beforeEach(async () => {
    await db
      .update(organization)
      .set({ conversationRetentionDays: null })
      .where(inArray(organization.id, orgIds));
  });

  it("is off by default: no notice, no recording, transcript still stored", async () => {
    const listed = await json<{ numbers: Array<{ recordCalls: boolean }> }>(
      call(owner, "GET", numbersPath(orgA)),
      200,
    );
    expect(listed.numbers[0]?.recordCalls).toBe(false);

    const { callId, transport, recorder } = await runCall(numberA.phoneNumber);
    const row = await callRow(callId);

    expect(recorder!.started).toBe(false);
    expect(transport.played.join(" ")).not.toContain("ar-SA:مسجلة");
    expect(await recordingsOf(row.conversationId)).toEqual([]);
    // The transcript: each turn is a message of the call's thread.
    const thread = await db
      .select({ senderType: message.senderType, content: message.content })
      .from(message)
      .where(eq(message.conversationId, row.conversationId));
    expect(thread).toEqual(
      expect.arrayContaining([
        { senderType: "visitor", content: "متى تفتحون؟" },
        { senderType: "agent", content: AI_TEXT },
      ]),
    );
  });

  it("lets only admins turn recording on, audited", async () => {
    const path = `${numbersPath(orgA)}/${numberA.id}`;
    await json(call(member, "PATCH", path, { recordCalls: true }), 403);
    const updated = await json<{ number: { recordCalls: boolean } }>(
      call(owner, "PATCH", path, { recordCalls: true }),
      200,
    );
    expect(updated.number.recordCalls).toBe(true);
    // Another workspace's number is not found.
    await json(
      call(owner, "PATCH", `${numbersPath(orgA)}/${numberB.id}`, {
        recordCalls: true,
      }),
      404,
    );
    const audits = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.action, "voice.recording_updated"),
        ),
      );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      resourceId: numberA.id,
      diff: { from: false, to: true },
    });
  });

  it("plays the notice before recording, then stores the recording on the call's thread", async () => {
    const {
      callId,
      transport,
      recorder: rec,
    } = await runCall(numberA.phoneNumber);
    const recorder = rec!;
    const row = await callRow(callId);

    // The notice comes first, before the greeting, and recording starts
    // only once it has been played in full.
    const played = transport.played.join(" ");
    const notice = `ar-SA:${RECORDING_NOTICE.ar.split(" ").at(-1)}`;
    expect(played.indexOf(notice)).toBeGreaterThanOrEqual(0);
    expect(played.indexOf(notice)).toBeLessThan(played.indexOf("ar-SA:مرحبًا،"));
    expect(recorder.playedBeforeStart.join(" ")).toContain(notice);
    // Recording waited until the notice had been played, not just queued.
    expect(drained.at(-1)?.join(" ")).toContain(notice);
    expect(recorder.stopped).toBe(true);

    const [recording] = await recordingsOf(row.conversationId);
    expect(recording).toMatchObject({
      workspaceId: orgA,
      mimeType: "audio/ogg",
      sizeBytes: recorder.audio.byteLength,
    });
    // Storage path tenancy: inside this workspace's conversation folder.
    expect(
      recording!.storagePath.startsWith(
        conversationStoragePrefix(orgA, row.conversationId),
      ),
    ).toBe(true);
    expect(store.get(recording!.storagePath)).toEqual(recorder.audio);

    // Attached to the "call ended" event; staff get a playable link.
    const [ended] = await db
      .select()
      .from(message)
      .where(eq(message.id, recording!.messageId!));
    expect(ended?.metadata).toMatchObject({ voiceCall: { callId } });
    const thread = await json<{
      messages: Array<{
        id: string;
        attachments: Array<{ mimeType: string; downloadUrl: string }>;
      }>;
    }>(
      call(
        member,
        "GET",
        `/api/organizations/${orgA}/inbox/conversations/${row.conversationId}/messages`,
      ),
      200,
    );
    const event = thread.messages.find((m) => m.id === ended!.id);
    expect(event?.attachments).toEqual([
      expect.objectContaining({
        mimeType: "audio/ogg",
        downloadUrl: `https://storage.test/get/${recording!.storagePath}`,
      }),
    ]);
  });

  it("keeps each workspace's recordings under its own prefixes", async () => {
    await json(
      call(ownerB, "PATCH", `${numbersPath(orgB)}/${numberB.id}`, {
        recordCalls: true,
      }),
      200,
    );
    const { callId } = await runCall(numberB.phoneNumber);
    const row = await callRow(callId);
    const [recording] = await recordingsOf(row.conversationId);
    expect(recording?.workspaceId).toBe(orgB);
    expect(
      pathsWithin([recording!.storagePath], workspaceStoragePrefixes(orgB)),
    ).toHaveLength(1);
    // Workspace A's erase and retention prefixes never reach it.
    expect(
      pathsWithin([recording!.storagePath], workspaceStoragePrefixes(orgA)),
    ).toEqual([]);
  });

  it("records nothing when the line cannot confirm the notice was heard", async () => {
    const { callId, transport, recorder } = await runCall(numberA.phoneNumber, {
      drain: false,
    });
    const row = await callRow(callId);
    expect(recorder!.started).toBe(false);
    expect(transport.played.join(" ")).not.toContain("ar-SA:مسجلة");
    expect(await recordingsOf(row.conversationId)).toEqual([]);
  });

  it("stops waiting for the notice when the call's minutes run out", async () => {
    const transport = Object.assign(createFakeCallTransport(), {
      drain: () => new Promise<void>(() => undefined),
    });
    const limit = new AbortController();
    setTimeout(() => limit.abort(), 10);
    await expect(
      playRecordingNotice({
        providers: {
          stt: createFakeSpeechToText(),
          tts: createFakeTextToSpeech(),
        },
        transport,
        language: "ar-SA",
        signal: limit.signal,
      }),
    ).resolves.toBeUndefined();
    expect(limit.signal.aborted).toBe(true);
  });

  it("gives up on a recorder that never stops, so the call still ends", async () => {
    const hung = {
      start: () => undefined,
      stop: () => new Promise<never>(() => undefined),
    };
    await expect(stopRecorder(hung, 10)).resolves.toBeNull();
  });

  it("stores nothing for audio that is not an allowed recording type", async () => {
    const { callId, recorder } = await runCall(numberA.phoneNumber, {
      mimeType: "text/html",
    });
    const row = await callRow(callId);
    expect(recorder!.started).toBe(true);
    expect(await recordingsOf(row.conversationId)).toEqual([]);
  });

  it("deletes the recording with its thread when retention expires it (#76)", async () => {
    const { callId } = await runCall(numberA.phoneNumber);
    const row = await callRow(callId);
    const [recording] = await recordingsOf(row.conversationId);
    expect(store.has(recording!.storagePath)).toBe(true);

    // The whole thread is older than a 90-day window.
    const old = sql`now() - interval '120 days'`;
    await db
      .update(conversation)
      .set({ lastMessageAt: old })
      .where(eq(conversation.id, row.conversationId));
    await db
      .update(message)
      .set({ createdAt: old })
      .where(eq(message.conversationId, row.conversationId));
    await db
      .update(messageAttachment)
      .set({ createdAt: old })
      .where(eq(messageAttachment.conversationId, row.conversationId));
    await db
      .update(organization)
      .set({ conversationRetentionDays: 90 })
      .where(eq(organization.id, orgA));

    const deleted: string[] = [];
    await sweepExpiredConversations({
      workspaceId: orgA,
      deleteObject: async (path) => {
        deleted.push(path);
        store.delete(path);
      },
    });
    expect(deleted).toContain(recording!.storagePath);
    expect(store.has(recording!.storagePath)).toBe(false);
    expect(await recordingsOf(row.conversationId)).toEqual([]);
  });

  it("runs sentiment and topic analysis on the call transcript (#477)", async () => {
    const prompts: string[] = [];
    const model = fakeAnalysisModel(
      {
        sentiment: "neutral",
        intent: "opening hours",
        topic: "مواعيد العمل",
        needsFollowUp: false,
        outcome: "resolved",
      },
      prompts,
    );
    const { callId } = await runCall(numberB.phoneNumber, { record: false });
    const row = await callRow(callId);
    await analyzeDueConversations({
      model,
      modelName: "fake-analysis",
      workspaceId: orgB,
      idleMs: 0,
      batchSize: 20,
    });
    const [analysis] = await db
      .select()
      .from(conversationAnalysis)
      .where(eq(conversationAnalysis.conversationId, row.conversationId));
    expect(analysis).toMatchObject({
      sentiment: "neutral",
      topic: "مواعيد العمل",
    });
    expect(prompts.join("\n")).toContain("متى تفتحون؟");
  });
});
