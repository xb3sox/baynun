/**
 * Issue #530: outbound AI call campaigns. The agent behind a workspace
 * number calls each contact of a segment, only inside calling hours (Saudi
 * defaults: 09:00–21:00 Riyadh time, no Friday), retries unanswered calls,
 * records a result per contact (answered, goal reached, follow-up needed)
 * and never calls a contact who opted out on any channel.
 *
 * Everything is fake: the telephony dialer, speech-to-text, text-to-speech,
 * the call's audio, the chat model gateway and the judge model; the worker
 * pass runs on a fake clock. No telephony, speech or model provider is ever
 * reached, and calls stay refused until providers exist (#481).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelConnection,
  contact,
  contactSegment,
  conversation,
  organization,
  user,
  voiceCall,
  voiceCampaign,
  voiceCampaignContact,
  voiceOptOut,
  whatsappOptOut,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  endOutboundCall,
  handleOutboundCall,
  runVoiceCampaignPass,
} from "../modules/voice/campaigns";
import { createFakeVoiceDialer, setVoiceDialer } from "../modules/voice/dialer";
import {
  createFakeCallTransport,
  createFakeNumberVerifier,
  createFakeSpeechToText,
  createFakeTextToSpeech,
} from "../modules/voice/fake";
import {
  hasLiveVoiceReservation,
  WEB_CALL_PROVIDER,
} from "../modules/voice/metering";
import {
  setVoiceNumberVerifier,
  setVoiceProviders,
} from "../modules/voice/providers";
import { fakeAnalysisModel } from "./fake-analysis-model";
import { withAgentStatus } from "./staff-alerts";

import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "أكيد، عندنا مواعيد بكرة.";

const spy = vi.hoisted(() => ({ prompts: [] as string[] }));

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
        spy.prompts.push(JSON.stringify(input));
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
          content: "Visits can be booked every day; slots open tomorrow.",
          sourceId: "src-fake",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

type Json = Record<string, unknown>;

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-7);
const MINUTE = 60_000;
const userIds: string[] = [];
const orgIds: string[] = [];
let seq = 0;

// The coming Friday, 12:00 Riyadh time (UTC+3): close to the real clock, so
// the new workspace's trial (and its call minutes) is still on.
const FRI_NOON = (() => {
  const day = new Date();
  day.setUTCHours(9, 0, 0, 0);
  while (day.getUTCDay() !== 5) day.setUTCDate(day.getUTCDate() + 1);
  return day;
})();
const SAT_0900 = new Date(FRI_NOON.getTime() + 21 * 60 * 60_000);
const SAT_1000 = new Date(FRI_NOON.getTime() + 22 * 60 * 60_000);

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `vcamp-${label}-${RUN_ID}@example.com`;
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

function phone(prefix: string): string {
  seq += 1;
  return `+966${prefix}${RUN_DIGITS}${String(seq).padStart(2, "0")}`;
}

const numbersPath = (orgId: string) =>
  `/api/organizations/${orgId}/channels/voice/numbers`;
const campaignsPath = (orgId: string) =>
  `/api/organizations/${orgId}/channels/voice/campaigns`;

/** The fake judge: a booking reaches the goal, anything else stays open. */
const judge = () =>
  fakeAnalysisModel((prompt) => ({
    status: prompt.includes("أحجز") ? "reached" : "open",
  }));

describe("outbound AI call campaigns (issue #530)", () => {
  const dialer = createFakeVoiceDialer();
  let owner: Actor;
  let member: Actor;
  let orgA: string;
  let orgB: string;
  let numberA: { id: string; phoneNumber: string };
  let agentId: string;
  let numberB: string;
  let unverifiedA: string;
  let segmentA: string;
  let segmentB: string;
  let campaignId: string;
  const people: Record<string, { id: string; phone: string }> = {};

  async function rowOf(name: string) {
    const [row] = await db
      .select()
      .from(voiceCampaignContact)
      .where(
        and(
          eq(voiceCampaignContact.campaignId, campaignId),
          eq(voiceCampaignContact.contactId, people[name]!.id),
        ),
      );
    return row!;
  }

  function pass(now: Date) {
    return runVoiceCampaignPass({ workspaceId: orgA, now, dialer });
  }

  beforeAll(async () => {
    setVoiceProviders({
      stt: createFakeSpeechToText(),
      tts: createFakeTextToSpeech(),
    });
    setVoiceDialer(dialer);
    // Numbers on the fake provider account are proven on connect (#751).
    const verifier = createFakeNumberVerifier();
    setVoiceNumberVerifier(verifier);
    owner = await signIn("owner");
    member = await signIn("member");
    orgA = await createOrg(owner, `vcamp-a-${RUN_ID}`);
    orgB = await createOrg(owner, `vcamp-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { organizationId: orgA, userId: member.id, role: "member" },
    });
    const [agentA, agentB] = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "vcamp-a", status: "active" },
        { workspaceId: orgB, name: "B", slug: "vcamp-b", status: "active" },
      ])
      .returning();
    agentId = agentA!.id;
    const phoneA = phone("11");
    const phoneB = phone("12");
    verifier.provision(phoneA, orgA);
    verifier.provision(phoneB, orgB);
    numberA = (
      await json<{ number: { id: string; phoneNumber: string } }>(
        call(owner, "POST", numbersPath(orgA), {
          agentId: agentA!.id,
          phoneNumber: phoneA,
          provider: "sip",
        }),
        201,
      )
    ).number;
    numberB = (
      await json<{ number: { id: string } }>(
        call(owner, "POST", numbersPath(orgB), {
          agentId: agentB!.id,
          phoneNumber: phoneB,
          provider: "sip",
        }),
        201,
      )
    ).number.id;
    // Not on the provider account: waits for its code, never calls out.
    unverifiedA = (
      await json<{ number: { id: string } }>(
        call(owner, "POST", numbersPath(orgA), {
          agentId: agentA!.id,
          phoneNumber: phone("13"),
          provider: "sip",
        }),
        201,
      )
    ).number.id;

    for (const name of [
      "booker",
      "silent",
      "whatsappStop",
      "stopper",
      "later",
      "lateStop",
    ]) {
      const p = phone("5");
      const [row] = await db
        .insert(contact)
        .values({ workspaceId: orgA, phone: p, name, channel: "whatsapp" })
        .returning({ id: contact.id });
      people[name] = { id: row!.id, phone: p };
    }
    // No phone: never in a call list.
    await db
      .insert(contact)
      .values({ workspaceId: orgA, visitorId: `v-${RUN_ID}`, name: "web" });

    // An earlier STOP on WhatsApp blocks calls too.
    const [conn] = await db
      .insert(channelConnection)
      .values({
        workspaceId: orgA,
        agentId: agentA!.id,
        phoneNumberId: `9${RUN_DIGITS}${seq}`,
        status: "connected",
      })
      .returning({ id: channelConnection.id });
    await db.insert(whatsappOptOut).values({
      workspaceId: orgA,
      connectionId: conn!.id,
      contactId: people.whatsappStop!.id,
      eventAt: new Date(),
      keyword: "stop",
    });

    const segments = await db
      .insert(contactSegment)
      .values([
        { workspaceId: orgA, name: "Everyone", filter: {} },
        { workspaceId: orgB, name: "Everyone", filter: {} },
      ])
      .returning({ id: contactSegment.id });
    segmentA = segments[0]!.id;
    segmentB = segments[1]!.id;
  }, 60_000);

  afterAll(async () => {
    setVoiceProviders(null);
    setVoiceDialer(null);
    setVoiceNumberVerifier(null);
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  const input = () => ({
    name: "Visit follow-up",
    goal: "The customer books a visit",
    openingText: "مرحبا، معك مساعد العيادة.",
    voiceNumberId: numberA.id,
    segmentId: segmentA,
    maxAttempts: 2,
    retryAfterMinutes: 60,
    callingHours: { start: 9, end: 21 },
    callingDays: [0, 1, 2, 3, 4, 6],
    timezone: "Asia/Riyadh",
  });

  describe("starting a campaign", () => {
    it("refuses a campaign while no telephony provider is set up (#481)", async () => {
      setVoiceDialer(null);
      const refused = await json<{ code: string }>(
        call(owner, "POST", campaignsPath(orgA), input()),
        409,
      );
      expect(refused.code).toBe("voice.providers_unavailable");
      setVoiceDialer(dialer);
    });

    it("refuses calling hours outside 09:00–21:00 and another workspace's number or segment", async () => {
      const statusOf = async (body: Json) =>
        (await call(owner, "POST", campaignsPath(orgA), body)).status;
      expect(
        await statusOf({ ...input(), callingHours: { start: 8, end: 21 } }),
      ).toBe(422);
      expect(
        await statusOf({ ...input(), callingHours: { start: 9, end: 22 } }),
      ).toBe(422);
      expect(await statusOf({ ...input(), voiceNumberId: numberB })).toBe(404);
      expect(await statusOf({ ...input(), segmentId: segmentB })).toBe(404);
      // A number not yet proven to be the workspace's never calls out.
      expect(await statusOf({ ...input(), voiceNumberId: unverifiedA })).toBe(
        409,
      );
    });

    it("lets only admins start one, audited", async () => {
      await json(call(member, "POST", campaignsPath(orgA), input()), 403);
      const created = await json<{ campaign: { id: string; status: string } }>(
        call(owner, "POST", campaignsPath(orgA), input()),
        201,
      );
      campaignId = created.campaign.id;
      expect(created.campaign.status).toBe("running");
      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "voice.campaign_created"),
          ),
        );
      expect(audit?.resourceId).toBe(campaignId);
    });
  });

  describe("calling", () => {
    it("calls nobody outside calling hours: a Friday pass waits for Saturday 09:00", async () => {
      const result = await pass(FRI_NOON);
      expect(result.started).toBe(1);
      expect(dialer.calls).toHaveLength(0);

      // Phone contacts only; the WhatsApp opt-out is skipped, never queued.
      expect((await rowOf("whatsappStop")).status).toBe("skipped");
      expect((await rowOf("whatsappStop")).statusReason).toBe(
        "contact_opted_out",
      );
      const booker = await rowOf("booker");
      expect(booker.status).toBe("queued");
      expect(booker.nextCallAt).toEqual(SAT_0900);
      const all = await db
        .select()
        .from(voiceCampaignContact)
        .where(eq(voiceCampaignContact.campaignId, campaignId));
      expect(all).toHaveLength(6);
    });

    it("defers contacts while live calls hold every minute, without failing (#903)", async () => {
      // The state the plan limits reach after one dial: a live call's
      // reservation covers the whole remaining quota.
      const [live] = await db
        .insert(voiceCall)
        .values({
          workspaceId: orgA,
          provider: "sip",
          providerCallId: `busy-${RUN_ID}`,
          fromNumber: numberA.phoneNumber,
          toNumber: people.booker!.phone,
          status: "in_progress",
          startedAt: SAT_0900,
          allowedMinutes: TEST_VOICE_MINUTES,
        })
        .returning({ id: voiceCall.id });
      const at = new Date(SAT_0900.getTime() + 5 * MINUTE);

      const result = await pass(at);
      expect(result.dialed).toBe(0);
      expect(dialer.calls).toHaveLength(0);
      const [campaign] = await db
        .select()
        .from(voiceCampaign)
        .where(eq(voiceCampaign.id, campaignId));
      expect(campaign?.status).toBe("running");
      const booker = await rowOf("booker");
      expect(booker.status).toBe("queued");
      expect(booker.nextCallAt).toEqual(new Date(at.getTime() + 5 * MINUTE));

      // The live call ends: its minutes return and later passes dial.
      await db.delete(voiceCall).where(eq(voiceCall.id, live!.id));
    });

    it("counts only reservations that can still come back as live (#903)", async () => {
      const now = new Date();
      const since = new Date(now.getTime() - 35 * MINUTE);
      const base = {
        workspaceId: orgA,
        fromNumber: numberA.phoneNumber,
        toNumber: people.booker!.phone,
        allowedMinutes: 30,
      };
      const rows = await db
        .insert(voiceCall)
        .values([
          // Abandoned widget call: the meter bills only what it used.
          {
            ...base,
            provider: WEB_CALL_PROVIDER,
            providerCallId: `stale-web-${RUN_ID}`,
            status: "in_progress",
            startedAt: new Date(now.getTime() - 20 * MINUTE),
            updatedAt: new Date(now.getTime() - 10 * MINUTE),
          },
          // Older than a lost call: never ends on its own.
          {
            ...base,
            provider: "sip",
            providerCallId: `lost-${RUN_ID}`,
            status: "ringing",
            startedAt: new Date(now.getTime() - 40 * MINUTE),
          },
        ])
        .returning({ id: voiceCall.id });
      expect(await hasLiveVoiceReservation(orgA, since, now)).toBe(false);

      const [fresh] = await db
        .insert(voiceCall)
        .values({
          ...base,
          provider: "sip",
          providerCallId: `fresh-${RUN_ID}`,
          status: "ringing",
          startedAt: now,
        })
        .returning({ id: voiceCall.id });
      expect(await hasLiveVoiceReservation(orgA, since, now)).toBe(true);

      await db
        .delete(voiceCall)
        .where(inArray(voiceCall.id, [...rows.map((r) => r.id), fresh!.id]));
    });

    it("rings nobody while the agent is paused, and fails nothing", async () => {
      const at = new Date(SAT_0900.getTime() + 20 * MINUTE);
      await withAgentStatus(agentId, "paused", async () => {
        expect((await pass(at)).dialed).toBe(0);
      });
      expect(dialer.calls).toHaveLength(0);
      const booker = await rowOf("booker");
      expect(booker).toMatchObject({ status: "queued", attempts: 0 });
      expect(booker.nextCallAt).toEqual(new Date(at.getTime() + 15 * MINUTE));
    });

    it("calls each queued contact once from the campaign's number", async () => {
      const result = await pass(SAT_1000);
      expect(result.dialed).toBe(5);
      expect(dialer.calls.map((c) => c.to).sort()).toEqual(
        ["booker", "silent", "stopper", "later", "lateStop"]
          .map((n) => people[n]!.phone)
          .sort(),
      );
      expect(new Set(dialer.calls.map((c) => c.from))).toEqual(
        new Set([numberA.phoneNumber]),
      );
      const booker = await rowOf("booker");
      expect(booker).toMatchObject({ status: "calling", attempts: 1 });
      const [placed] = await db
        .select()
        .from(voiceCall)
        .where(eq(voiceCall.id, booker.lastCallId!));
      expect(placed).toMatchObject({
        direction: "outbound",
        status: "ringing",
        toNumber: people.booker!.phone,
      });
      expect(placed!.allowedMinutes).toBeGreaterThan(0);

      // A second pass at once places no second call.
      expect((await pass(SAT_1000)).dialed).toBe(0);
    });
  });

  describe("results per contact", () => {
    it("an answered call that reaches the goal: opening line, opt-out hint, billed minutes", async () => {
      const transport = createFakeCallTransport();
      const done = handleOutboundCall({
        callId: (await rowOf("booker")).lastCallId!,
        transport,
        model: judge(),
      });
      await transport.waitForPlayed("مرحبا");
      await transport.waitForPlayed("توقف");
      transport.say("تمام أبي أحجز زيارة بكرة");
      await transport.waitForPlayed("مواعيد");
      transport.hangUpCaller();
      const outcome = await done;
      expect(outcome).toMatchObject({ answered: true, status: "completed" });

      // The agent was told the campaign's goal for this call.
      expect(spy.prompts.at(-1)).toContain(
        "<call_goal>The customer books a visit</call_goal>",
      );
      const booker = await rowOf("booker");
      expect(booker).toMatchObject({ status: "goal_reached", answered: true });
      const [placed] = await db
        .select()
        .from(voiceCall)
        .where(eq(voiceCall.id, booker.lastCallId!));
      expect(placed!.status).toBe("completed");
      expect(placed!.billedMinutes).toBeGreaterThanOrEqual(1);
      const [conv] = await db
        .select()
        .from(conversation)
        .where(eq(conversation.id, placed!.conversationId!));
      expect(conv).toMatchObject({
        channel: "voice",
        contactId: people.booker!.id,
      });
    });

    it("an answered call with the goal still open needs a follow-up", async () => {
      const transport = createFakeCallTransport();
      const done = handleOutboundCall({
        callId: (await rowOf("later")).lastCallId!,
        transport,
        model: judge(),
      });
      await transport.waitForPlayed("توقف");
      transport.say("ممكن تتصلون بعدين");
      await transport.waitForPlayed("مواعيد");
      transport.hangUpCaller();
      await done;
      expect(await rowOf("later")).toMatchObject({
        status: "follow_up",
        answered: true,
      });
    });

    it("a contact who asks to stop is opted out of calls at once, audited", async () => {
      const transport = createFakeCallTransport();
      const callId = (await rowOf("stopper")).lastCallId!;
      const done = handleOutboundCall({ callId, transport, model: judge() });
      await transport.waitForPlayed("توقف");
      const modelCalls = spy.prompts.length;
      // A second utterance right after the stop request: the goodbye is
      // still spoken, the call ends, and no agent turn answers it.
      transport.say("لا تتصلون علي مرة ثانية");
      transport.say("وش اسم الشركة؟");
      await done;
      expect(transport.played.join(" ")).toContain("السلامة");
      expect(transport.hungUp).toBe(true);
      expect(spy.prompts.length).toBe(modelCalls);
      expect(await rowOf("stopper")).toMatchObject({
        status: "opted_out",
        answered: true,
      });
      const [consent] = await db
        .select()
        .from(voiceOptOut)
        .where(eq(voiceOptOut.contactId, people.stopper!.id));
      expect(consent).toMatchObject({
        optedOut: true,
        source: "call",
        callId,
      });
      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "voice.contact_opted_out"),
          ),
        );
      expect(audit?.resourceId).toBe(people.stopper!.id);
    });

    it("retries an unanswered call after the wait, then gives up", async () => {
      const first = (await rowOf("silent")).lastCallId!;
      await endOutboundCall(
        first,
        { status: "no_answer" },
        { now: new Date(SAT_1000.getTime() + MINUTE) },
      );
      const queued = await rowOf("silent");
      expect(queued).toMatchObject({ status: "queued", attempts: 1 });
      expect(queued.nextCallAt).toEqual(
        new Date(SAT_1000.getTime() + 61 * MINUTE),
      );
      const [unanswered] = await db
        .select()
        .from(voiceCall)
        .where(eq(voiceCall.id, first));
      expect(unanswered).toMatchObject({
        status: "rejected",
        endReason: "no_answer",
        billedMinutes: 0,
      });

      // Not before the wait is over.
      expect(
        (await pass(new Date(SAT_1000.getTime() + 30 * MINUTE))).dialed,
      ).toBe(0);
      expect(
        (await pass(new Date(SAT_1000.getTime() + 62 * MINUTE))).dialed,
      ).toBe(1);
      const second = await rowOf("silent");
      expect(second).toMatchObject({ status: "calling", attempts: 2 });
      await endOutboundCall(
        second.lastCallId!,
        { status: "busy" },
        { now: new Date(SAT_1000.getTime() + 63 * MINUTE) },
      );
      expect(await rowOf("silent")).toMatchObject({
        status: "no_answer",
        answered: false,
        statusReason: "busy",
      });
    });

    it("honours an opt-out from another channel made after the campaign started", async () => {
      const callId = (await rowOf("lateStop")).lastCallId!;
      await endOutboundCall(
        callId,
        { status: "no_answer" },
        { now: new Date(SAT_1000.getTime() + MINUTE) },
      );
      await db.insert(voiceOptOut).values({
        workspaceId: orgA,
        contactId: people.lateStop!.id,
        eventAt: new Date(),
        source: "staff",
      });
      const before = dialer.calls.length;
      await pass(new Date(SAT_1000.getTime() + 3 * 60 * MINUTE));
      expect(dialer.calls.length).toBe(before);
      expect(await rowOf("lateStop")).toMatchObject({
        status: "opted_out",
        statusReason: "contact_opted_out",
      });
    });

    it("lists the results per contact for members, and the campaign completes", async () => {
      await pass(new Date(SAT_1000.getTime() + 4 * 60 * MINUTE));
      const listed = await json<{
        campaign: { status: string };
        contacts: Array<{
          contactId: string;
          status: string;
          answered: boolean;
        }>;
      }>(call(member, "GET", `${campaignsPath(orgA)}/${campaignId}`), 200);
      expect(listed.campaign.status).toBe("completed");
      const byId = new Map(listed.contacts.map((c) => [c.contactId, c]));
      expect(byId.get(people.booker!.id)?.status).toBe("goal_reached");
      expect(byId.get(people.later!.id)?.status).toBe("follow_up");
      expect(byId.get(people.stopper!.id)?.status).toBe("opted_out");
      expect(byId.get(people.silent!.id)?.status).toBe("no_answer");

      // Another workspace never sees it.
      await json(
        call(owner, "GET", `${campaignsPath(orgB)}/${campaignId}`),
        404,
      );
    });

    it("a cancelled campaign stops its queued contacts and calls no one", async () => {
      const created = await json<{ campaign: { id: string } }>(
        call(owner, "POST", campaignsPath(orgA), {
          ...input(),
          name: "Second",
        }),
        201,
      );
      await pass(FRI_NOON);
      await json(
        call(
          owner,
          "POST",
          `${campaignsPath(orgA)}/${created.campaign.id}/cancel`,
        ),
        200,
      );
      const before = dialer.calls.length;
      await pass(SAT_1000);
      expect(dialer.calls.length).toBe(before);
      const rows = await db
        .select({ status: voiceCampaignContact.status })
        .from(voiceCampaignContact)
        .where(eq(voiceCampaignContact.campaignId, created.campaign.id));
      expect(rows.every((r) => r.status !== "queued")).toBe(true);
    });

    it("never dials a number the contact no longer has", async () => {
      const created = await json<{ campaign: { id: string } }>(
        call(owner, "POST", campaignsPath(orgA), { ...input(), name: "Third" }),
        201,
      );
      await pass(FRI_NOON);
      await db
        .update(contact)
        .set({ phone: phone("7") })
        .where(eq(contact.id, people.booker!.id));
      const before = dialer.calls.length;
      await pass(SAT_1000);
      expect(dialer.calls.slice(before).map((c) => c.to)).not.toContain(
        people.booker!.phone,
      );
      const [row] = await db
        .select()
        .from(voiceCampaignContact)
        .where(
          and(
            eq(voiceCampaignContact.campaignId, created.campaign.id),
            eq(voiceCampaignContact.contactId, people.booker!.id),
          ),
        );
      expect(row).toMatchObject({
        status: "skipped",
        statusReason: "phone_changed",
      });
    });
  });
});
