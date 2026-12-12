/**
 * Issue #607 against Postgres: the analysis job stores each conversation's
 * outcome, settling the (fake) model's proposal with the database signals
 * (staff reply, appointment request, lead, last-reply refusal, follow-up),
 * and the Analytics resolution report counts only strict AI resolutions,
 * filtered by agent and channel, never across workspaces. No paid API.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { desc, eq, inArray } from "@workspace/db";
import {
  agent,
  appointmentRequest,
  conversation,
  conversationAnalysis,
  lead,
  message,
  messageFeedback,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { analyzeDueConversations } from "../modules/analysis/service";
import { getResolutionReport } from "../modules/overview/resolution";
import { fakeAnalysisModel } from "./fake-analysis-model";

import type { ConversationOutcome } from "@workspace/db/schema";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY_MS = 24 * 60 * 60 * 1000;
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(name: string): Promise<Actor> {
  const email = `outcome-${name}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name },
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
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  return id;
}

const get = (actor: Actor, path: string) =>
  appRouter.request(`${ORIGIN}${path}`, {
    headers: { cookie: actor.cookie, origin: ORIGIN },
  });

/** The fake model reads the marker word in the transcript. */
const model = fakeAnalysisModel((prompt) => {
  const marker = /\[(\w+)\]/.exec(prompt.split("Conversation:\n")[1] ?? "");
  const key = marker?.[1] ?? "resolved";
  return {
    sentiment: "neutral",
    intent: `intent ${key}`,
    topic: `topic ${key}`,
    needsFollowUp: key === "followup",
    outcome: key === "ongoing" ? "ongoing" : "resolved",
  };
});

let owner: Actor;
let outsider: Actor;
let orgA: string;
let orgB: string;
let englishAgentId: string;
let arabicAgentId: string;
let foreignAgentId: string;
const conv: Record<string, string> = {};

type Line = {
  senderType: "visitor" | "agent" | "human";
  content: string;
  isRefusal?: boolean;
  senderRef?: string;
};

async function newConversation(
  key: string,
  input: {
    workspaceId?: string;
    agentId: string;
    channel?: "widget" | "whatsapp" | "playground";
    lines?: Line[];
    visitorId?: string;
    createdAt?: Date;
    csatRating?: "up" | "down";
  },
) {
  const createdAt = input.createdAt ?? new Date();
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: input.workspaceId ?? orgA,
      agentId: input.agentId,
      visitorId: input.visitorId ?? `v-${key}-${RUN_ID}`,
      channel: input.channel ?? "widget",
      createdAt,
      lastMessageAt: createdAt,
      ...(input.csatRating
        ? { csatRating: input.csatRating, csatAt: createdAt }
        : {}),
    })
    .returning({ id: conversation.id });
  conv[key] = row!.id;
  const lines = input.lines ?? [];
  for (const [index, line] of lines.entries()) {
    await db.insert(message).values({
      conversationId: row!.id,
      ...line,
      createdAt: new Date(Date.now() - (lines.length - index) * 1000),
    });
  }
  return row!.id;
}

/** An already analysed conversation (the report's own cases). */
async function analysed(
  key: string,
  input: Parameters<typeof newConversation>[1] & {
    outcome: ConversationOutcome;
    sentiment?: "positive" | "neutral" | "negative";
    topic?: string;
  },
) {
  const id = await newConversation(key, input);
  await db.insert(conversationAnalysis).values({
    conversationId: id,
    workspaceId: input.workspaceId ?? orgA,
    sentiment: input.sentiment ?? "neutral",
    intent: `intent ${key}`,
    topic: input.topic ?? `topic ${key}`,
    outcome: input.outcome,
    analyzedAt: new Date(),
  });
  return id;
}

const outcomeOf = async (key: string) =>
  (
    await db
      .select({ outcome: conversationAnalysis.outcome })
      .from(conversationAnalysis)
      .where(eq(conversationAnalysis.conversationId, conv[key]!))
  )[0]?.outcome;

const visitorAnd = (marker: string, reply: Partial<Line> = {}): Line[] => [
  { senderType: "visitor", content: `Question [${marker}]` },
  { senderType: "agent", content: "An answer.", ...reply },
];

describe("Issue #607: conversation outcome and strict AI resolution rate", () => {
  beforeAll(async () => {
    owner = await signIn("owner");
    outsider = await signIn("outsider");
    orgA = await createOrg(owner, `outcome-a-${RUN_ID}`);
    orgB = await createOrg(owner, `outcome-b-${RUN_ID}`);
    const [english, arabic, foreign] = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "Store", slug: `outcome-en-${RUN_ID}` },
        {
          workspaceId: orgA,
          name: "متجر",
          slug: `outcome-ar-${RUN_ID}`,
          branding: { language: "ar" },
        },
        { workspaceId: orgB, name: "Other", slug: `outcome-b-${RUN_ID}` },
      ])
      .returning();
    englishAgentId = english!.id;
    arabicAgentId = arabic!.id;
    foreignAgentId = foreign!.id;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("stores the outcome, settled by the database signals", async () => {
    const agentId = englishAgentId;
    await newConversation("resolved", { agentId, lines: visitorAnd("ok") });
    await newConversation("refusedLast", {
      agentId,
      lines: visitorAnd("refused", { isRefusal: true }),
    });
    const withLead = await newConversation("withLead", {
      agentId,
      lines: visitorAnd("lead"),
    });
    await db.insert(lead).values({
      workspaceId: orgA,
      agentId,
      conversationId: withLead,
      visitorId: "v-lead",
      phone: "+966500000607",
    });
    const withBooking = await newConversation("withBooking", {
      agentId,
      lines: visitorAnd("booking"),
    });
    await db.insert(appointmentRequest).values({
      workspaceId: orgA,
      agentId,
      conversationId: withBooking,
      service: "Cleaning",
    });
    await newConversation("staffReplied", {
      agentId,
      lines: [
        ...visitorAnd("staff"),
        { senderType: "human", content: "Done.", senderRef: owner.id },
      ],
    });
    await newConversation("followUp", {
      agentId,
      lines: visitorAnd("followup"),
    });
    await newConversation("ongoing", { agentId, lines: visitorAnd("ongoing") });
    await newConversation("arabic", {
      agentId: arabicAgentId,
      channel: "whatsapp",
      lines: [
        { senderType: "visitor", content: "توصلون جدة؟ [ar]" },
        { senderType: "agent", content: "نعم خلال يومين." },
        { senderType: "visitor", content: "شكرا" },
      ],
    });

    const result = await analyzeDueConversations({
      model,
      modelName: "gpt-4o-mini",
      workspaceId: orgA,
      idleMs: 0,
      batchSize: 20,
    });
    expect(result).toMatchObject({ claimed: 8, analyzed: 8, failed: 0 });

    expect(await outcomeOf("resolved")).toBe("resolved");
    // The unresolved signals: the last AI reply refused, a follow-up owed.
    expect(await outcomeOf("refusedLast")).toBe("unresolved");
    expect(await outcomeOf("followUp")).toBe("unresolved");
    // The model said resolved; the database knows better.
    expect(await outcomeOf("withLead")).toBe("lead");
    expect(await outcomeOf("withBooking")).toBe("booked");
    expect(await outcomeOf("staffReplied")).toBe("escalated");
    expect(await outcomeOf("ongoing")).toBe("ongoing");
    expect(await outcomeOf("arabic")).toBe("resolved");
  });

  it("counts only settled resolutions without a person, an unhappy customer or a return", async () => {
    const agentId = englishAgentId;
    // Quiet for longer than the return window: settled.
    const settled = (days: number) => new Date(Date.now() - days * DAY_MS);
    await analysed("settledResolved", {
      agentId,
      outcome: "resolved",
      createdAt: settled(10),
    });
    await analysed("unhappy", {
      agentId,
      outcome: "resolved",
      sentiment: "negative",
      createdAt: settled(10),
    });
    await analysed("csatDown", {
      agentId,
      outcome: "resolved",
      csatRating: "down",
      createdAt: settled(10),
    });
    // A thumbs-down on one AI reply (not the conversation rating).
    const replyDown = await analysed("replyDown", {
      agentId,
      outcome: "resolved",
      createdAt: settled(10),
      lines: [
        { senderType: "visitor", content: "Hours?" },
        { senderType: "agent", content: "9 to 5." },
      ],
    });
    const [reply] = await db
      .select({ id: message.id })
      .from(message)
      .where(eq(message.conversationId, replyDown))
      .orderBy(desc(message.createdAt))
      .limit(1);
    await db.insert(messageFeedback).values({
      workspaceId: orgA,
      agentId,
      conversationId: replyDown,
      messageId: reply!.id,
      rating: "down",
    });
    // The same visitor came back the next day about the same topic.
    await analysed("cameBackFirst", {
      agentId,
      outcome: "resolved",
      topic: "refund",
      visitorId: `v-repeat-${RUN_ID}`,
      createdAt: settled(12),
    });
    await analysed("cameBackLater", {
      agentId,
      outcome: "unresolved",
      topic: "refund",
      visitorId: `v-repeat-${RUN_ID}`,
      createdAt: settled(11),
    });
    // A teammate replied after the analysis said resolved.
    await analysed("lateStaff", {
      agentId,
      outcome: "resolved",
      createdAt: settled(10),
      lines: [{ senderType: "human", content: "Hi!", senderRef: owner.id }],
    });
    // Never counted: the playground, and another workspace.
    await analysed("playground", {
      agentId,
      outcome: "resolved",
      channel: "playground",
      createdAt: settled(10),
    });
    await analysed("foreign", {
      workspaceId: orgB,
      agentId: foreignAgentId,
      outcome: "resolved",
      createdAt: settled(10),
    });

    // The first test's 7 finished conversations are recent: their return
    // window is still open, so they are pending, not resolved yet.
    const report = await getResolutionReport(orgA, 30);
    expect(report.totals).toMatchObject({
      analyzed: 15,
      finished: 14,
      pending: 7,
      aiResolved: 1,
      outcomes: {
        resolved: 8,
        lead: 1,
        booked: 1,
        escalated: 1,
        unresolved: 3,
        ongoing: 1,
      },
      excluded: { humanTookPart: 1, unhappy: 3, cameBack: 1 },
    });
    expect(report.totals.rate).toBeCloseTo(1 / 7);
    expect(report.byChannel).toEqual([
      {
        channel: "widget",
        analyzed: 14,
        finished: 13,
        pending: 6,
        aiResolved: 1,
        rate: 1 / 7,
      },
      {
        channel: "whatsapp",
        analyzed: 1,
        finished: 1,
        pending: 1,
        aiResolved: 0,
        rate: null,
      },
    ]);
    expect(
      report.byAgent.map((row) => [row.name, row.aiResolved, row.pending]),
    ).toEqual([
      ["Store", 1, 6],
      ["متجر", 0, 1],
    ]);

    // The 7-day view: everything in it is still in its return window.
    const week = await getResolutionReport(orgA, 7);
    expect(week.totals).toMatchObject({ aiResolved: 0, rate: null });
    expect(week.totals.pending).toBe(week.totals.finished);

    const other = await getResolutionReport(orgB, 30);
    expect(other.totals).toMatchObject({ analyzed: 1, aiResolved: 1 });
  });

  it("filters by agent and channel over the API, members only", async () => {
    const base = `/api/organizations/${orgA}/overview/resolution`;
    const byChannel = await get(owner, `${base}?days=30&channel=whatsapp`);
    expect(byChannel.status).toBe(200);
    const channelReport = (await byChannel.json()) as Awaited<
      ReturnType<typeof getResolutionReport>
    >;
    expect(channelReport.filter).toEqual({
      agentId: null,
      channel: "whatsapp",
    });
    expect(channelReport.totals).toMatchObject({
      finished: 1,
      pending: 1,
      aiResolved: 0,
      rate: null,
    });

    const byAgent = await get(
      owner,
      `${base}?days=30&agentId=${englishAgentId}`,
    );
    const agentReport = (await byAgent.json()) as Awaited<
      ReturnType<typeof getResolutionReport>
    >;
    expect(agentReport.totals).toMatchObject({ finished: 13, aiResolved: 1 });
    expect(agentReport.byAgent.map((row) => row.agentId)).toEqual([
      englishAgentId,
    ]);

    const both = await get(
      owner,
      `${base}?days=7&agentId=${englishAgentId}&channel=whatsapp`,
    );
    expect(
      ((await both.json()) as { totals: { analyzed: number } }).totals.analyzed,
    ).toBe(0);

    // Tenancy: another workspace's agent, a non-member, the playground.
    expect(
      (await get(owner, `${base}?days=7&agentId=${foreignAgentId}`)).status,
    ).toBe(404);
    expect((await get(outsider, `${base}?days=7`)).status).toBe(403);
    expect((await get(owner, `${base}?days=7&channel=playground`)).status).toBe(
      422,
    );
  });
});
