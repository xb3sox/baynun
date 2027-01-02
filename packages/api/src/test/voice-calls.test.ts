/**
 * Issue #526: inbound AI phone calls. Real HTTP through Hono with Better
 * Auth sessions for the owner screens; calls run end to end through
 * `handleInboundCall` with FAKE speech-to-text, text-to-speech and call
 * transport (no telephony or speech provider is ever reached). The model
 * gateway and retrieval are mocked (no AI calls).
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
import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  conversation,
  message,
  organization,
  user,
  voiceCall,
  voiceNumber,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { handleInboundCall } from "../modules/voice/call";
import {
  createFakeCallTransport,
  createFakeNumberVerifier,
  createFakeSpeechToText,
  createFakeTextToSpeech,
} from "../modules/voice/fake";
import {
  setVoiceNumberVerifier,
  setVoiceProviders,
} from "../modules/voice/providers";
import { startInboundCall } from "../modules/voice/service";
import { transferPromptsOf } from "../modules/voice/transfer";
import {
  handedOff,
  staffStateOf,
  TEAM_REPLY,
  withAgentStatus,
} from "./staff-alerts";

import type { StreamGenerationInput } from "../modules/core/contracts";
import type {
  FakeCallTransport,
  FakeNumberVerifier,
} from "../modules/voice/fake";

const AI_TEXT = "نفتح من **9** الصبح.";

const spy = vi.hoisted(() => ({
  modelCalls: [] as StreamGenerationInput[],
}));

/**
 * These tests exercise call logic (reservations, concurrency, campaigns), not
 * plan numbers, which the owner sets (#903). Pin the quota they run against.
 */
const TEST_VOICE_MINUTES = 1_000;

vi.mock("../modules/billing/entitlements", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/billing/entitlements")>();
  return {
    ...actual,
    resolveWorkspaceEntitlements: async (
      ...args: Parameters<typeof actual.resolveWorkspaceEntitlements>
    ) => {
      const resolved = await actual.resolveWorkspaceEntitlements(...args);
      return {
        ...resolved,
        limits: {
          ...resolved.limits,
          maxMonthlyVoiceMinutes: TEST_VOICE_MINUTES,
        },
      };
    },
  };
});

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

// Object storage is empty and in memory: a contact erase lists and deletes
// nothing, and no S3 is needed.
vi.mock("@workspace/storage/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/storage/server")>();
  return {
    ...actual,
    listObjects: async () => ({ paths: [] }),
    deleteObject: async () => undefined,
  };
});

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
  const email = `voice-${label}-${RUN_ID}@example.com`;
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

const numbersPath = (orgId: string) =>
  `/api/organizations/${orgId}/channels/voice/numbers`;
const callsPath = (orgId: string) =>
  `/api/organizations/${orgId}/channels/voice/calls`;

function saudiNumber(): string {
  seq += 1;
  return `+9661${RUN_DIGITS}${String(seq).padStart(2, "0")}`;
}

/** Any six-digit code other than `code`. */
function wrongCode(code: string): string {
  return code === "000000" ? "111111" : "000000";
}

function callId(): string {
  seq += 1;
  return `sip-${RUN_ID}-${seq}`;
}

const fakeProviders = () => ({
  stt: createFakeSpeechToText(),
  tts: createFakeTextToSpeech({ wordDelayMs: 2 }),
});

function startCall(
  to: string,
  transport: FakeCallTransport,
  opts: { from?: string; providerCallId?: string } = {},
) {
  return handleInboundCall({
    request: {
      provider: "sip",
      providerCallId: opts.providerCallId ?? callId(),
      from: opts.from ?? "+966500000001",
      to,
    },
    transport,
  });
}

/** `text` as the fake line plays it in Arabic, word by word. */
const spoken = (text: string) => text.split(" ").map((word) => `ar-SA:${word}`);

describe("inbound AI phone calls (issue #526)", () => {
  let owner: Actor;
  let member: Actor;
  let orgA: string;
  let orgB: string;
  let agentA: string;
  let agentB: string;
  let numberA: { id: string; phoneNumber: string };
  let verifier: FakeNumberVerifier;

  beforeAll(async () => {
    setVoiceProviders(fakeProviders());
    verifier = createFakeNumberVerifier();
    setVoiceNumberVerifier(verifier);
    owner = await signIn("owner");
    member = await signIn("member");
    orgA = await createOrg(owner, `voice-a-${RUN_ID}`);
    orgB = await createOrg(owner, `voice-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { organizationId: orgA, userId: member.id, role: "member" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "voice-a", status: "active" },
        { workspaceId: orgB, name: "B", slug: "voice-b", status: "active" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
    // Provisioned on our provider account: proven, connected at once.
    const created = await json<{ number: { id: string; phoneNumber: string } }>(
      call(owner, "POST", numbersPath(orgA), {
        agentId: agentA,
        phoneNumber: provisionedNumber(orgA),
        provider: "sip",
      }),
      201,
    );
    numberA = created.number;
  }, 60_000);

  afterAll(async () => {
    setVoiceProviders(null);
    setVoiceNumberVerifier(null);
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  beforeEach(() => {
    spy.modelCalls.length = 0;
  });

  /** A number on our provider account: connected without a code (#751). */
  function provisionedNumber(workspaceId: string): string {
    const phone = saudiNumber();
    verifier.provision(phone, workspaceId);
    return phone;
  }

  describe("connecting a number", () => {
    it("connects a number to an agent, audited, and lists it with minutes", async () => {
      const listed = await json<{
        numbers: Array<{ id: string; agentId: string; provider: string }>;
        minutes: { used: number; limit: number; remaining: number };
        providersConfigured: boolean;
      }>(call(owner, "GET", numbersPath(orgA)), 200);
      expect(listed.numbers).toEqual([
        expect.objectContaining({
          id: numberA.id,
          agentId: agentA,
          provider: "sip",
        }),
      ]);
      // A new workspace is on the trial (Growth limits).
      expect(listed.minutes.limit).toBe(1_000);
      expect(listed.providersConfigured).toBe(true);

      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "voice.number_connected"),
          ),
        );
      expect(audit?.resourceId).toBe(numberA.id);
    });

    it("refuses a malformed number, a taken number and another workspace's agent", async () => {
      const bad = await json<{ code: string }>(
        call(owner, "POST", numbersPath(orgA), {
          agentId: agentA,
          phoneNumber: "0112345678",
          provider: "sip",
        }),
        422,
      );
      expect(bad.code).toBe("voice.invalid_number");

      const taken = await json<{ code: string }>(
        call(owner, "POST", numbersPath(orgB), {
          agentId: agentB,
          phoneNumber: numberA.phoneNumber,
          provider: "sip",
        }),
        409,
      );
      expect(taken.code).toBe("voice.number_taken");

      const res = await call(owner, "POST", numbersPath(orgB), {
        agentId: agentA,
        phoneNumber: saudiNumber(),
        provider: "sip",
      });
      expect(res.status).toBe(404);
    });

    it("lets only admins manage numbers; members read calls", async () => {
      expect((await call(member, "GET", numbersPath(orgA))).status).toBe(403);
      expect(
        (
          await call(member, "POST", numbersPath(orgA), {
            agentId: agentA,
            phoneNumber: saudiNumber(),
            provider: "sip",
          })
        ).status,
      ).toBe(403);
      expect((await call(member, "GET", callsPath(orgA))).status).toBe(200);
      // Another workspace's member sees nothing of it.
      const outsider = await signIn("outsider");
      expect((await call(outsider, "GET", callsPath(orgA))).status).toBe(403);
    });
  });

  describe("proving number ownership (issue #751)", () => {
    interface Claim {
      number: { id: string; status: string; verifiedAt: string | null };
      verification: {
        method: "provisioned" | "code";
        codeSent: boolean;
        expiresAt: string | null;
      };
    }
    const verifyPath = (orgId: string, numberId: string) =>
      `${numbersPath(orgId)}/${numberId}/verify`;
    const claim = (orgId: string, agentId: string, phoneNumber: string) =>
      call(owner, "POST", numbersPath(orgId), {
        agentId,
        phoneNumber,
        provider: "sip",
      });
    const dial = (to: string) =>
      startInboundCall({
        provider: "sip",
        providerCallId: callId(),
        from: "+966500000001",
        to,
      });

    it("connects a number provisioned on our provider account at once", async () => {
      const listed = await json<{
        numbers: Array<{ id: string; status: string; verifiedAt: unknown }>;
      }>(call(owner, "GET", numbersPath(orgA)), 200);
      expect(listed.numbers.find((n) => n.id === numberA.id)).toMatchObject({
        status: "connected",
        verifiedAt: expect.any(String),
      });
    });

    it("keeps any other number pending, ignored by routing, until its code is entered", async () => {
      const phone = saudiNumber();
      const created = await json<Claim>(claim(orgA, agentA, phone), 201);
      expect(created.number).toMatchObject({
        status: "pending",
        verifiedAt: null,
      });
      expect(created.verification).toMatchObject({
        method: "code",
        codeSent: true,
        expiresAt: expect.any(String),
      });
      const code = verifier.lastCodeFor(phone);
      expect(code).toMatch(/^\d{6}$/);

      // Inbound routing ignores a pending number.
      await expect(dial(phone)).resolves.toEqual({
        kind: "reject",
        reason: "unknown_number",
      });

      const wrong = await json<{ code: string }>(
        call(owner, "POST", verifyPath(orgA, created.number.id), {
          code: wrongCode(code!),
        }),
        422,
      );
      expect(wrong.code).toBe("voice.wrong_code");

      const verified = await json<Claim>(
        call(owner, "POST", verifyPath(orgA, created.number.id), { code }),
        200,
      );
      expect(verified.number).toMatchObject({
        status: "connected",
        verifiedAt: expect.any(String),
      });
      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "voice.number_verified"),
            eq(auditEvent.resourceId, created.number.id),
          ),
        );
      expect(audit).toBeDefined();

      // Nothing of the code leaks to the client.
      const listed = await call(owner, "GET", numbersPath(orgA));
      expect(await listed.text()).not.toMatch(/codeHash|verificationCode/);
      await json(
        call(owner, "DELETE", `${numbersPath(orgA)}/${created.number.id}`),
        200,
      );
    });

    it("stops a second workspace claiming a connected or pending number, or verifying another's claim", async () => {
      // Connected (proven) number.
      const taken = await json<{ code: string }>(
        claim(orgB, agentB, numberA.phoneNumber),
        409,
      );
      expect(taken.code).toBe("voice.number_taken");

      // Pending claim, not expired yet.
      const phone = saudiNumber();
      const pending = await json<Claim>(claim(orgA, agentA, phone), 201);
      const squat = await json<{ code: string }>(
        claim(orgB, agentB, phone),
        409,
      );
      expect(squat.code).toBe("voice.number_taken");

      // B cannot enter a code for A's claim, even the right one.
      const res = await call(
        owner,
        "POST",
        verifyPath(orgB, pending.number.id),
        {
          code: verifier.lastCodeFor(phone),
        },
      );
      expect(res.status).toBe(404);
      const [row] = await db
        .select()
        .from(voiceNumber)
        .where(eq(voiceNumber.id, pending.number.id));
      expect(row).toMatchObject({ workspaceId: orgA, status: "pending" });
      // A number held for A on our provider account is not proven for B.
      const forA = saudiNumber();
      verifier.provision(forA, orgA);
      const claimedByB = await json<Claim>(claim(orgB, agentB, forA), 201);
      expect(claimedByB.number.status).toBe("pending");
      await json(
        call(owner, "DELETE", `${numbersPath(orgB)}/${claimedByB.number.id}`),
        200,
      );

      // B never received a code for A's number.
      expect(verifier.sent.filter((s) => s.phoneNumber === phone)).toHaveLength(
        1,
      );
    });

    it("expires an unproven claim so it cannot squat the number", async () => {
      const phone = saudiNumber();
      const pending = await json<Claim>(claim(orgA, agentA, phone), 201);
      const code = verifier.lastCodeFor(phone);
      await db
        .update(voiceNumber)
        .set({ verificationExpiresAt: new Date(Date.now() - 1_000) })
        .where(eq(voiceNumber.id, pending.number.id));

      const expired = await json<{ code: string }>(
        call(owner, "POST", verifyPath(orgA, pending.number.id), { code }),
        410,
      );
      expect(expired.code).toBe("voice.code_expired");

      // The real owner (workspace B) can now claim it; A's claim is gone.
      const owned = await json<Claim>(claim(orgB, agentB, phone), 201);
      expect(owned.number.status).toBe("pending");
      const rows = await db
        .select()
        .from(voiceNumber)
        .where(eq(voiceNumber.phoneNumber, phone));
      expect(rows).toEqual([
        expect.objectContaining({ id: owned.number.id, workspaceId: orgB }),
      ]);
    });

    it("connects the workspace's own pending claim once the number is provisioned for it", async () => {
      const phone = saudiNumber();
      const pending = await json<Claim>(claim(orgA, agentA, phone), 201);
      verifier.provision(phone, orgA);
      const proven = await json<Claim>(claim(orgA, agentA, phone), 201);
      expect(proven.number).toMatchObject({
        id: pending.number.id,
        status: "connected",
        verifiedAt: expect.any(String),
      });
      await json(
        call(owner, "DELETE", `${numbersPath(orgA)}/${pending.number.id}`),
        200,
      );
    });

    it("locks a claim after too many wrong codes and throttles resends", async () => {
      const phone = saudiNumber();
      const pending = await json<Claim>(claim(orgA, agentA, phone), 201);
      const code = verifier.lastCodeFor(phone)!;

      // An immediate resend is throttled.
      const resend = await json<{ code: string }>(
        claim(orgA, agentA, phone),
        429,
      );
      expect(resend.code).toBe("voice.code_recently_sent");

      for (let i = 0; i < 5; i += 1) {
        await json(
          call(owner, "POST", verifyPath(orgA, pending.number.id), {
            code: wrongCode(code),
          }),
          422,
        );
      }
      const locked = await json<{ code: string }>(
        call(owner, "POST", verifyPath(orgA, pending.number.id), { code }),
        429,
      );
      expect(locked.code).toBe("voice.too_many_attempts");
      await expect(dial(phone)).resolves.toEqual({
        kind: "reject",
        reason: "unknown_number",
      });

      // Disconnecting and claiming again resets neither lock nor throttle.
      const numberUrl = `${numbersPath(orgA)}/${pending.number.id}`;
      await json(call(owner, "DELETE", numberUrl), 200);
      expect((await call(owner, "DELETE", numberUrl)).status).toBe(404);
      const listed = await json<{ numbers: Array<{ id: string }> }>(
        call(owner, "GET", numbersPath(orgA)),
        200,
      );
      expect(listed.numbers.map((n) => n.id)).not.toContain(pending.number.id);
      expect(
        (
          await call(owner, "POST", verifyPath(orgA, pending.number.id), {
            code,
          })
        ).status,
      ).toBe(404);
      const again = await json<{ code: string }>(
        claim(orgA, agentA, phone),
        429,
      );
      expect(again.code).toBe("voice.too_many_attempts");
      // The number stays held for A until the claim expires.
      expect((await claim(orgB, agentB, phone)).status).toBe(409);
    });

    it("throttles a resend after disconnecting a fresh claim", async () => {
      const phone = saudiNumber();
      const pending = await json<Claim>(claim(orgB, agentB, phone), 201);
      await json(
        call(owner, "DELETE", `${numbersPath(orgB)}/${pending.number.id}`),
        200,
      );
      const resend = await json<{ code: string }>(
        claim(orgB, agentB, phone),
        429,
      );
      expect(resend.code).toBe("voice.code_recently_sent");
    });

    it("caps the unproven claims a workspace may hold at once", async () => {
      // B holds 3 open claims by now (pending or disconnected, unexpired).
      const res = await json<{ code: string }>(
        claim(orgB, agentB, saudiNumber()),
        429,
      );
      expect(res.code).toBe("voice.too_many_claims");
    });

    it("keeps a claim pending while no verifier is configured", async () => {
      setVoiceNumberVerifier(null);
      try {
        const created = await json<Claim>(
          claim(orgA, agentA, saudiNumber()),
          201,
        );
        expect(created.number.status).toBe("pending");
        expect(created.verification.codeSent).toBe(false);
      } finally {
        setVoiceNumberVerifier(verifier);
      }
    });
  });

  describe("answering a call", () => {
    it("greets, answers from knowledge, records the call in the inbox and meters minutes", async () => {
      const transport = createFakeCallTransport();
      const done = startCall(numberA.phoneNumber, transport, {
        from: "+966 50 000 0002",
      });
      await transport.waitForPlayed("ar-SA:مساعدتك؟");
      transport.say("متى تفتحون؟");
      await transport.waitForPlayed("ar-SA:الصبح");
      transport.hangUpCaller();
      const outcome = await done;
      expect(outcome).toMatchObject({
        answered: true,
        status: "completed",
        turns: 1,
      });
      if (!outcome.answered) throw new Error("not answered");

      // Spoken without markdown.
      expect(transport.played.join(" ")).toContain(
        "ar-SA:نفتح ar-SA:من ar-SA:9 ar-SA:الصبح.",
      );
      // The agent got the phone-call style instructions.
      expect(spy.modelCalls).toHaveLength(1);
      expect(JSON.stringify(spy.modelCalls[0])).toContain("PHONE CALL");

      const [row] = await db
        .select()
        .from(voiceCall)
        .where(eq(voiceCall.id, outcome.callId));
      expect(row).toMatchObject({
        workspaceId: orgA,
        voiceNumberId: numberA.id,
        status: "completed",
        fromNumber: "+966500000002",
        toNumber: numberA.phoneNumber,
      });
      expect(row!.endedAt).not.toBeNull();
      // Any started minute is billed.
      expect(row!.billedMinutes).toBe(1);

      const [conv] = await db
        .select()
        .from(conversation)
        .where(eq(conversation.id, row!.conversationId!));
      expect(conv).toMatchObject({ channel: "voice", agentId: agentA });
      const thread = await db
        .select()
        .from(message)
        .where(eq(message.conversationId, conv!.id))
        .orderBy(asc(message.createdAt), asc(message.id));
      expect(
        thread.map((m) => [m.senderType, m.content, m.deliveryStatus]),
      ).toEqual([
        ["visitor", "متى تفتحون؟", expect.anything()],
        ["agent", AI_TEXT, "sent"],
        [
          "system",
          expect.stringMatching(/^Call ended after 0:\d\d\.$/),
          "sent",
        ],
      ]);
      expect(thread[2]!.metadata).toMatchObject({
        voiceCall: { callId: row!.id, status: "completed" },
      });

      // Listed for staff with status and duration; minutes counted.
      const calls = await json<{
        calls: Array<{ id: string; status: string; durationSeconds: number }>;
      }>(call(member, "GET", callsPath(orgA)), 200);
      expect(calls.calls[0]).toMatchObject({
        id: row!.id,
        status: "completed",
        durationSeconds: row!.durationSeconds,
      });
      const listed = await json<{ minutes: { used: number } }>(
        call(owner, "GET", numbersPath(orgA)),
        200,
      );
      expect(listed.minutes.used).toBeGreaterThanOrEqual(1);
    });

    it("after hours: says it is closed, rings no one, takes a message (issue #1061)", async () => {
      const closed = "نحن مغلقون الآن. اترك رسالتك وسنعاود الاتصال.";
      await db
        .update(agent)
        .set({
          businessHours: {
            enabled: true,
            timezone: "UTC",
            schedule: [],
            outOfHoursMessage: closed,
          },
        })
        .where(eq(agent.id, agentA));
      try {
        const transport = createFakeCallTransport({
          answerTransfer: () => ({ answered: false, reason: "no_answer" }),
        });
        const providerCallId = callId();
        const done = startCall(numberA.phoneNumber, transport, {
          providerCallId,
        });
        await transport.waitForPlayed("ar-SA:مساعدتك؟");
        const [row] = await db
          .select()
          .from(voiceCall)
          .where(eq(voiceCall.providerCallId, providerCallId));
        const conversationId = row!.conversationId!;
        // An assigned teammate is who a handoff would ring.
        await db
          .update(conversation)
          .set({ assignedUserId: member.id })
          .where(eq(conversation.id, conversationId));
        const heardBefore = transport.played.length;
        transport.say("متى تفتحون؟");
        await transport.waitForPlayed("ar-SA:الاتصال.");
        transport.say("اتصلوا بي غدًا");
        await done;

        expect(transport.played.slice(heardBefore)).toEqual([
          ...spoken(closed),
          ...spoken(transferPromptsOf("ar-SA").thanks),
        ]);
        expect(transport.transfers).toEqual([]);
        expect(await staffStateOf(conversationId)).toEqual(
          handedOff("out_of_hours"),
        );
        const thread = await db
          .select({ content: message.content, metadata: message.metadata })
          .from(message)
          .where(eq(message.conversationId, conversationId));
        expect(
          thread.find((m) => m.content === "اتصلوا بي غدًا")?.metadata,
        ).toMatchObject({ voice: { voicemail: true } });
      } finally {
        await db
          .update(agent)
          .set({ businessHours: null })
          .where(eq(agent.id, agentA));
      }
    });

    it("a paused agent takes no call", async () => {
      await withAgentStatus(agentA, "paused", async () => {
        const transport = createFakeCallTransport();
        await expect(
          startCall(numberA.phoneNumber, transport),
        ).resolves.toEqual({ answered: false, reason: "agent_inactive" });
        expect(transport.played).toEqual([]);
      });
    });

    it("paused during a call: says the team will reply, and hands it over", async () => {
      const transport = createFakeCallTransport();
      const providerCallId = callId();
      const done = startCall(numberA.phoneNumber, transport, {
        providerCallId,
      });
      await transport.waitForPlayed("ar-SA:مساعدتك؟");
      await withAgentStatus(agentA, "paused", async () => {
        transport.say("متى تفتحون؟");
        // The team is rung; nobody answers, so the caller leaves a message.
        await transport.waitForPlayed(
          spoken(transferPromptsOf("ar-SA").voicemail).join(" "),
        );
      });
      transport.say("شكرًا");
      await done;
      const [row] = await db
        .select()
        .from(voiceCall)
        .where(eq(voiceCall.providerCallId, providerCallId));
      const replies = await db
        .select({ content: message.content })
        .from(message)
        .where(
          and(
            eq(message.conversationId, row!.conversationId!),
            eq(message.senderType, "agent"),
          ),
        );
      expect(replies.map((m) => m.content)).toContain(TEAM_REPLY.ar);
      expect(transport.played).toEqual(
        expect.arrayContaining(spoken(TEAM_REPLY.ar)),
      );
      expect(await staffStateOf(row!.conversationId!)).toEqual(
        handedOff("agent_not_live"),
      );
    });

    it("lets the caller interrupt the agent (barge-in)", async () => {
      const transport = createFakeCallTransport();
      const done = startCall(numberA.phoneNumber, transport);
      await transport.waitForPlayed("ar-SA:مرحبًا،");
      // The caller talks over the greeting.
      transport.say("~");
      transport.say("سؤال");
      await transport.waitForPlayed("ar-SA:الصبح");
      transport.hangUpCaller();
      const outcome = await done;
      expect(outcome).toMatchObject({ answered: true, bargeIns: 1 });
      expect(transport.clears).toBe(1);
      expect(transport.played).not.toContain("ar-SA:مساعدتك؟");
    });

    it("refuses calls to unknown numbers and redelivered calls", async () => {
      const unknown = createFakeCallTransport();
      await expect(startCall(saudiNumber(), unknown)).resolves.toEqual({
        answered: false,
        reason: "unknown_number",
      });
      expect(unknown.hungUp).toBe(true);

      const providerCallId = callId();
      const first = createFakeCallTransport();
      const firstDone = startCall(numberA.phoneNumber, first, {
        providerCallId,
      });
      await first.waitForPlayed("ar-SA:مرحبًا،");
      const again = createFakeCallTransport();
      await expect(
        startCall(numberA.phoneNumber, again, { providerCallId }),
      ).resolves.toEqual({ answered: false, reason: "duplicate" });
      first.hangUpCaller();
      await firstDone;
    });

    it("refuses calls once the plan's minutes are used up", async () => {
      const number = await json<{ number: { phoneNumber: string } }>(
        call(owner, "POST", numbersPath(orgB), {
          agentId: agentB,
          phoneNumber: provisionedNumber(orgB),
          provider: "sip",
        }),
        201,
      );
      await db.insert(voiceCall).values({
        workspaceId: orgB,
        provider: "sip",
        providerCallId: callId(),
        fromNumber: "+966500000003",
        toNumber: number.number.phoneNumber,
        status: "completed",
        durationSeconds: 60_000,
        billedMinutes: 1_000,
        endedAt: new Date(),
      });
      const transport = createFakeCallTransport();
      await expect(
        startCall(number.number.phoneNumber, transport),
      ).resolves.toEqual({ answered: false, reason: "no_minutes" });
      expect(transport.played).toEqual([]);

      const rejected = await db
        .select()
        .from(voiceCall)
        .where(
          and(
            eq(voiceCall.workspaceId, orgB),
            eq(voiceCall.status, "rejected"),
          ),
        );
      expect(rejected).toEqual([
        expect.objectContaining({ endReason: "no_minutes", billedMinutes: 0 }),
      ]);
    });

    it("reserves minutes per call so concurrent calls cannot overspend", async () => {
      // A fresh owner: the trial (1,000 minutes) is one per person.
      const ownerC = await signIn("owner-c");
      const orgC = await createOrg(ownerC, `voice-c-${RUN_ID}`);
      const [agentC] = await db
        .insert(agent)
        .values({
          workspaceId: orgC,
          name: "C",
          slug: "voice-c",
          status: "active",
        })
        .returning();
      const number = await json<{ number: { phoneNumber: string } }>(
        call(ownerC, "POST", numbersPath(orgC), {
          agentId: agentC!.id,
          phoneNumber: provisionedNumber(orgC),
          provider: "sip",
        }),
        201,
      );
      // The trial allows 1,000 minutes: 30 are left, one call's reservation.
      await db.insert(voiceCall).values({
        workspaceId: orgC,
        provider: "sip",
        providerCallId: callId(),
        fromNumber: "+966500000004",
        toNumber: number.number.phoneNumber,
        status: "completed",
        billedMinutes: 970,
        endedAt: new Date(),
      });
      const first = createFakeCallTransport();
      const firstDone = startCall(number.number.phoneNumber, first);
      await first.waitForPlayed("ar-SA:مرحبًا،");
      const second = createFakeCallTransport();
      await expect(
        startCall(number.number.phoneNumber, second),
      ).resolves.toEqual({ answered: false, reason: "no_minutes" });
      first.hangUpCaller();
      const outcome = await firstDone;
      if (!outcome.answered) throw new Error("not answered");
      const [row] = await db
        .select()
        .from(voiceCall)
        .where(eq(voiceCall.id, outcome.callId));
      expect(row).toMatchObject({ allowedMinutes: 30, billedMinutes: 1 });
    });

    it("blanks the caller number when the contact is erased, keeping minutes", async () => {
      const transport = createFakeCallTransport();
      const done = startCall(numberA.phoneNumber, transport, {
        from: "+966500000077",
      });
      await transport.waitForPlayed("ar-SA:مرحبًا،");
      transport.hangUpCaller();
      const outcome = await done;
      if (!outcome.answered) throw new Error("not answered");
      const [before] = await db
        .select()
        .from(voiceCall)
        .where(eq(voiceCall.id, outcome.callId));
      await json(
        call(
          owner,
          "POST",
          `/api/organizations/${orgA}/privacy/contacts/${before!.contactId}/erase`,
          { confirm: before!.contactId },
        ),
        200,
      );
      const [after] = await db
        .select()
        .from(voiceCall)
        .where(eq(voiceCall.id, outcome.callId));
      expect(after).toMatchObject({
        fromNumber: "erased",
        contactId: null,
        conversationId: null,
        billedMinutes: before!.billedMinutes,
      });
    });

    it("refuses calls while no speech provider is configured", async () => {
      setVoiceProviders(null);
      try {
        const transport = createFakeCallTransport();
        await expect(
          startCall(numberA.phoneNumber, transport),
        ).resolves.toEqual({ answered: false, reason: "not_configured" });
      } finally {
        setVoiceProviders(fakeProviders());
      }
    });

    it("stops answering after the number is disconnected", async () => {
      await json(
        call(owner, "DELETE", `${numbersPath(orgA)}/${numberA.id}`),
        200,
      );
      const transport = createFakeCallTransport();
      await expect(startCall(numberA.phoneNumber, transport)).resolves.toEqual({
        answered: false,
        reason: "unknown_number",
      });
      // Past calls keep their history.
      const calls = await json<{ calls: unknown[] }>(
        call(owner, "GET", callsPath(orgA)),
        200,
      );
      expect(calls.calls.length).toBeGreaterThan(0);
    });
  });
});
