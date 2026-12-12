/**
 * Issue #477: the worker's conversation analysis job end to end against
 * Postgres, with a fake model provider answering Arabic and English
 * fixtures (no paid API): claiming, metering, custom fields, triage rules,
 * the negative-sentiment handoff (per agent, off by default) and its notice
 * to the customer, retries, the agent settings API, and the Analytics
 * numbers and CSV export.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  conversation,
  conversationAnalysis,
  conversationLabel,
  label,
  message,
  organization,
  user,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { analyzeDueConversations } from "../modules/analysis/service";
import {
  recordVisitorMessage,
  transitionConversation,
} from "../modules/escalation/handoff";
import { getWorkspaceOverview } from "../modules/overview/service";
import { fakeAnalysisModel } from "./fake-analysis-model";

import type { AgentAnalysisSettings } from "@workspace/db/schema";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const MODEL = "gpt-4o-mini";
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `analysis-${label}-${RUN_ID}@example.com`;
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

interface RequestOptions {
  method?: string;
  body?: string;
}

function request(actor: Actor, path: string, init: RequestOptions = {}) {
  return appRouter.request(`${ORIGIN}${path}`, {
    ...init,
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
  });
}

/** Arabic complaint, English question, English complaint, a failure. */
const FIXTURES = {
  arabicLate: {
    sentiment: "negative",
    intent: "طلب استرجاع",
    topic: "تأخير الشحن",
    needsFollowUp: true,
    outcome: "unresolved",
    fields: { order_number: "12345", product: "Abaya" },
  },
  englishShipping: {
    sentiment: "positive",
    intent: "shipping question",
    topic: "Delivery",
    needsFollowUp: false,
    outcome: "resolved",
  },
  englishRefund: {
    sentiment: "negative",
    intent: "refund request",
    topic: "refund",
    needsFollowUp: true,
    outcome: "unresolved",
  },
  invalid: { sentiment: "furious" },
  /** For the English agent once it has a custom field (`plan`). */
  waitingForTeam: {
    sentiment: "neutral",
    intent: "refund request",
    topic: "refund",
    needsFollowUp: true,
    outcome: "unresolved",
    fields: { plan: null },
  },
  /** After a teammate's answer: nothing left to follow up. */
  staffAnswered: {
    sentiment: "neutral",
    intent: "refund request",
    topic: "refund",
    needsFollowUp: false,
    outcome: "resolved",
    fields: { plan: null },
  },
} as const;

/** The Arabic "a teammate will reply" notice (common.json). */
const ARABIC_NOTICE = "سيرد عليك أحد أعضاء فريقنا";

/** The fake provider picks the fixture from the transcript it is sent. */
const prompts: string[] = [];
const model = fakeAnalysisModel((prompt) => {
  if (prompt.includes("refund was sent")) return FIXTURES.staffAnswered;
  if (prompt.includes("Where is my money")) return FIXTURES.waitingForTeam;
  if (prompt.includes("طلبي")) return FIXTURES.arabicLate;
  if (prompt.includes("SIMULATE FAILURE")) return FIXTURES.invalid;
  if (prompt.includes("refund")) return FIXTURES.englishRefund;
  return FIXTURES.englishShipping;
}, prompts);

const SETTINGS = (lateLabelId: string): AgentAnalysisSettings => ({
  fields: [
    { key: "order_number", name: "رقم الطلب", type: "text" },
    {
      key: "product",
      name: "المنتج",
      type: "enum",
      options: ["Abaya", "Shoes"],
    },
  ],
  rules: [
    { field: "order_number", equals: "12345", priority: "urgent" },
    { field: "topic", equals: "تاخير الشحن", labelIds: [lateLabelId] },
  ],
  negativeSentimentHandoff: true,
});

let owner: Actor;
let orgA: string;
let orgB: string;
let arabicAgentId: string;
let englishAgentId: string;
let lateLabelId: string;
let foreignLabelId: string;
const conv: Record<string, string> = {};

async function newConversation(
  key: string,
  agentId: string,
  lines: { senderType: "visitor" | "agent"; content: string }[],
  channel: "widget" | "playground" | "whatsapp" = "widget",
) {
  const [row] = await db
    .insert(conversation)
    .values({ workspaceId: orgA, agentId, visitorId: `v-${key}`, channel })
    .returning({ id: conversation.id });
  conv[key] = row!.id;
  for (const [index, line] of lines.entries()) {
    await db.insert(message).values({
      conversationId: row!.id,
      ...line,
      createdAt: new Date(Date.now() - (lines.length - index) * 1000),
    });
  }
}

const analysisOf = async (key: string) =>
  (
    await db
      .select()
      .from(conversationAnalysis)
      .where(eq(conversationAnalysis.conversationId, conv[key]!))
  )[0];

const conversationOf = async (key: string) =>
  (
    await db.select().from(conversation).where(eq(conversation.id, conv[key]!))
  )[0];

/** The AI messages the customer reads, oldest first. */
const agentMessagesOf = (key: string) =>
  db
    .select({
      id: message.id,
      content: message.content,
      deliveryStatus: message.deliveryStatus,
    })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conv[key]!),
        eq(message.senderType, "agent"),
      ),
    )
    .orderBy(message.createdAt);

const pass = () =>
  analyzeDueConversations({
    model,
    modelName: MODEL,
    workspaceId: orgA,
    idleMs: 0,
    batchSize: 20,
  });

describe("Issue #477: conversation analysis job", () => {
  beforeAll(async () => {
    owner = await signIn("owner");
    orgA = await createOrg(owner, `analysis-a-${RUN_ID}`);
    orgB = await createOrg(owner, `analysis-b-${RUN_ID}`);
    const [late] = await db
      .insert(label)
      .values({ workspaceId: orgA, name: "Late delivery" })
      .returning();
    const [foreign] = await db
      .insert(label)
      .values({ workspaceId: orgB, name: "Other workspace" })
      .returning();
    lateLabelId = late!.id;
    foreignLabelId = foreign!.id;
    const [arabic, english] = await db
      .insert(agent)
      .values([
        {
          workspaceId: orgA,
          name: "متجر",
          slug: `analysis-ar-${RUN_ID}`,
          branding: { language: "ar" },
          analysisSettings: SETTINGS(lateLabelId),
        },
        {
          workspaceId: orgA,
          name: "Store",
          slug: `analysis-en-${RUN_ID}`,
          branding: { language: "en" },
        },
      ])
      .returning();
    arabicAgentId = arabic!.id;
    englishAgentId = english!.id;

    await newConversation("arabic", arabicAgentId, [
      {
        senderType: "visitor",
        content: "طلبي رقم 12345 متأخر أسبوعين! أبي أسترجع فلوسي",
      },
      { senderType: "agent", content: "نعتذر عن التأخير، سنتابع طلبك." },
    ]);
    await newConversation("english", englishAgentId, [
      { senderType: "visitor", content: "Do you ship the abaya to Jeddah?" },
      { senderType: "agent", content: "Yes, in 2 to 3 days." },
    ]);
    await newConversation("englishUpset", englishAgentId, [
      { senderType: "visitor", content: "This is terrible, I want a refund" },
    ]);
    await newConversation(
      "playground",
      arabicAgentId,
      [{ senderType: "visitor", content: "طلبي متأخر" }],
      "playground",
    );
    await newConversation("noVisitor", arabicAgentId, [
      { senderType: "agent", content: "Welcome!" },
    ]);
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("analyses due conversations in Arabic and English and meters each call", async () => {
    const result = await pass();
    expect(result).toEqual({
      claimed: 3,
      analyzed: 3,
      failed: 0,
      deferred: 0,
      handedOff: 1,
    });

    const arabic = await analysisOf("arabic");
    expect(arabic).toMatchObject({
      workspaceId: orgA,
      sentiment: "negative",
      intent: "طلب استرجاع",
      topic: "تأخير الشحن",
      needsFollowUp: true,
      // Issue #607: this result hands it to a teammate.
      outcome: "escalated",
      model: MODEL,
      attempts: 0,
      nextAttemptAt: null,
      fields: {
        order_number: { name: "رقم الطلب", value: "12345" },
        product: { name: "المنتج", value: "Abaya" },
      },
    });
    expect(arabic?.analyzedAt).toBeInstanceOf(Date);
    expect(await analysisOf("english")).toMatchObject({
      sentiment: "positive",
      topic: "delivery",
      needsFollowUp: false,
      outcome: "resolved",
      fields: {},
    });
    // Never analysed: the playground and a conversation without a visitor.
    expect(await analysisOf("playground")).toBeUndefined();
    expect(await analysisOf("noVisitor")).toBeUndefined();

    // The Arabic agent's labels are asked for in Arabic, the English one's
    // in English; the transcript is sent as data.
    const arabicPrompt = prompts.find((p) => p.includes("طلبي"));
    expect(arabicPrompt).toContain("in Arabic");
    expect(arabicPrompt).toContain("order_number");
    expect(prompts.find((p) => p.includes("abaya"))).toContain("in English");

    const usage = await db
      .select()
      .from(aiCostEvent)
      .where(eq(aiCostEvent.workspaceId, orgA));
    expect(usage).toHaveLength(3);
    for (const event of usage) {
      expect(event).toMatchObject({
        model: MODEL,
        promptTokens: 120,
        completionTokens: 30,
        status: "completed",
      });
      expect(Number(event.estimatedCostUsd)).toBeGreaterThan(0);
    }
    expect(usage.filter((e) => e.agentId === arabicAgentId)).toHaveLength(1);
  }, 30_000);

  it("applies the agent's rules: priority and labels", async () => {
    expect((await conversationOf("arabic"))?.priority).toBe("urgent");
    const labels = await db
      .select({ labelId: conversationLabel.labelId })
      .from(conversationLabel)
      .where(eq(conversationLabel.conversationId, conv.arabic!));
    expect(labels).toEqual([{ labelId: lateLabelId }]);
    // The English agent has no rules.
    expect((await conversationOf("englishUpset"))?.priority).toBe("normal");
  });

  it("hands a negative conversation to a human only where the agent turned it on", async () => {
    const arabic = await conversationOf("arabic");
    expect(arabic).toMatchObject({
      status: "waiting",
      handlingMode: "human",
      escalationReason: "frustration_detected",
    });
    // The customer is told a teammate will reply, in the agent's language.
    const notices = await agentMessagesOf("arabic");
    expect(notices.at(-1)?.content).toContain(ARABIC_NOTICE);
    // Off by default: the English agent keeps answering an upset customer.
    expect(await conversationOf("englishUpset")).toMatchObject({
      status: "active",
      handlingMode: "ai",
    });
    expect(await agentMessagesOf("englishUpset")).toEqual([]);
  });

  it("analyses again only after a new visitor message", async () => {
    expect((await pass()).claimed).toBe(0);

    // A teammate lowers the priority; re-analysis with the same values
    // must not raise it again.
    await db
      .update(conversation)
      .set({ priority: "low" })
      .where(eq(conversation.id, conv.arabic!));
    for (const key of ["arabic", "english"]) {
      await db.insert(message).values({
        conversationId: conv[key]!,
        senderType: "visitor",
        content: key === "arabic" ? "طلبي ما وصل للحين" : "Thanks!",
      });
    }
    const second = await pass();
    expect(second).toMatchObject({ claimed: 2, analyzed: 2, handedOff: 0 });
    expect((await conversationOf("arabic"))?.priority).toBe("low");
  }, 30_000);

  it("meters a failed call, backs off and gives the revision up after three tries", async () => {
    await newConversation("failing", englishAgentId, [
      { senderType: "visitor", content: "SIMULATE FAILURE please" },
    ]);
    const first = await pass();
    expect(first).toMatchObject({ claimed: 1, failed: 1, analyzed: 0 });
    const row = await analysisOf("failing");
    expect(row).toMatchObject({ attempts: 1, analyzedAt: null });
    expect(row?.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now());
    const [errored] = await db
      .select()
      .from(aiCostEvent)
      .where(
        and(
          eq(aiCostEvent.workspaceId, orgA),
          eq(aiCostEvent.status, "errored"),
        ),
      );
    expect(errored?.promptTokens).toBeGreaterThan(0);
    // Backing off: not claimed again right away.
    expect((await pass()).claimed).toBe(0);

    // Two more due attempts, then the revision is given up.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await db
        .update(conversationAnalysis)
        .set({ nextAttemptAt: new Date(Date.now() - 60_000) })
        .where(eq(conversationAnalysis.conversationId, conv.failing!));
      expect(await pass()).toMatchObject({ claimed: 1, failed: 1 });
    }
    expect(await analysisOf("failing")).toMatchObject({
      attempts: 0,
      nextAttemptAt: null,
      analyzedAt: null,
    });
    expect((await pass()).claimed).toBe(0);
  }, 30_000);

  it("saves the owner's fields and rules through the agent API", async () => {
    const path = `/api/organizations/${orgA}/agents/${englishAgentId}`;
    const patch = (analysisSettings: unknown) =>
      request(owner, path, {
        method: "PATCH",
        body: JSON.stringify({ analysisSettings }),
      });
    const settings = {
      fields: [{ key: "plan", name: "Plan", type: "enum", options: ["Pro"] }],
      rules: [
        { field: "plan", equals: "pro", priority: "high" },
        { field: "sentiment", equals: "negative", labelIds: [lateLabelId] },
      ],
      negativeSentimentHandoff: true,
    };
    const foreign = await patch({
      ...settings,
      rules: [
        { field: "sentiment", equals: "negative", labelIds: [foreignLabelId] },
      ],
    });
    expect(foreign.status).toBe(422);
    expect(((await foreign.json()) as { code?: string }).code).toBe(
      "agent.analysis_unknown_label",
    );
    expect(
      (
        await patch({
          ...settings,
          rules: [{ field: "mood", equals: "x", priority: "high" }],
        })
      ).status,
    ).toBe(422);

    expect((await patch(settings)).status).toBe(200);
    const res = await request(owner, path);
    const body = (await res.json()) as {
      agent: { analysisSettings: AgentAnalysisSettings | null };
    };
    expect(body.agent.analysisSettings).toEqual(settings);
  }, 30_000);

  it("shows the sentiment split, top topics and follow-ups on Analytics, and in the CSV", async () => {
    const overview = await getWorkspaceOverview(orgA, 7);
    expect(overview.insights.sentiment).toEqual({
      analyzed: 3,
      positive: 1,
      neutral: 0,
      negative: 2,
    });
    expect(overview.insights.topics).toEqual(
      expect.arrayContaining([
        { topic: "تأخير الشحن", conversations: 1 },
        { topic: "delivery", conversations: 1 },
        { topic: "refund", conversations: 1 },
      ]),
    );
    expect(overview.insights.followUp.count).toBe(2);
    expect(overview.insights.followUp.items.map((item) => item.id)).toEqual(
      expect.arrayContaining([conv.arabic, conv.englishUpset]),
    );
    // One agent's numbers only.
    const english = await getWorkspaceOverview(
      orgA,
      7,
      new Date(),
      englishAgentId,
    );
    expect(english.insights.sentiment.analyzed).toBe(2);

    const res = await request(
      owner,
      `/api/organizations/${orgA}/overview/export`,
    );
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toContain("sentiment_negative,2,");
    expect(csv).toContain("needs_follow_up,2,");
    expect(csv).toContain(
      "conversation_id,created_at,channel,status,priority,sentiment,intent,topic,needs_follow_up,custom_fields",
    );
    const arabicRow = csv
      .split("\r\n")
      .find((line) => line.startsWith(conv.arabic!));
    expect(arabicRow).toContain(
      `negative,طلب استرجاع,تأخير الشحن,yes,"{""المنتج"":""Abaya"",""رقم الطلب"":""12345""}"`,
    );
  }, 30_000);
  it("sends the handoff notice on WhatsApp through the outbox", async () => {
    await newConversation(
      "whatsapp",
      arabicAgentId,
      [{ senderType: "visitor", content: "طلبي رقم 12345 ما وصل!" }],
      "whatsapp",
    );
    expect(await pass()).toMatchObject({ claimed: 1, handedOff: 1 });
    const [notice] = await agentMessagesOf("whatsapp");
    expect(notice).toMatchObject({ deliveryStatus: "pending" });
    expect(notice?.content).toContain(ARABIC_NOTICE);
    const jobs = await db
      .select({ status: whatsappSendJob.status })
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, notice!.id));
    expect(jobs).toEqual([{ status: "queued" }]);
  }, 30_000);

  it("re-reads a conversation needing a follow-up once a teammate replies", async () => {
    await newConversation("staffReply", englishAgentId, [
      { senderType: "visitor", content: "Where is my money? I asked for it" },
    ]);
    expect(await pass()).toMatchObject({ claimed: 1, analyzed: 1 });
    expect((await analysisOf("staffReply"))?.needsFollowUp).toBe(true);
    const listed = async () =>
      (await getWorkspaceOverview(orgA, 7)).insights.followUp.items.map(
        (item) => item.id,
      );
    expect(await listed()).toContain(conv.staffReply);

    await db.insert(message).values({
      conversationId: conv.staffReply!,
      senderType: "human",
      content: "Your refund was sent today.",
    });
    expect(await pass()).toMatchObject({ claimed: 1, analyzed: 1 });
    expect((await analysisOf("staffReply"))?.needsFollowUp).toBe(false);
    expect(await listed()).not.toContain(conv.staffReply);

    // Nothing left to follow up: another staff message is not re-read.
    await db.insert(message).values({
      conversationId: conv.staffReply!,
      senderType: "human",
      content: "Anything else?",
    });
    expect((await pass()).claimed).toBe(0);
  }, 30_000);

  it("hands a reopened conversation off again, not one handed back to the AI", async () => {
    await newConversation("reopened", arabicAgentId, [
      { senderType: "visitor", content: "طلبي متأخر وما أحد يرد" },
    ]);
    expect(await pass()).toMatchObject({ claimed: 1, handedOff: 1 });
    const visitorWrites = (content: string) =>
      recordVisitorMessage({
        workspaceId: orgA,
        conversationId: conv.reopened!,
        content,
      });
    const transition = (event: "resume_ai" | "close") =>
      transitionConversation({
        workspaceId: orgA,
        conversationId: conv.reopened!,
        event,
        actor: { type: "system" },
      });

    // A teammate hands it back to the AI; the same mood is not escalated.
    await transition("resume_ai");
    await visitorWrites("طلبي للحين ما وصل");
    expect(await pass()).toMatchObject({ claimed: 1, handedOff: 0 });
    expect((await conversationOf("reopened"))?.status).toBe("active");

    // Resolved, then the customer comes back upset: a new episode.
    await transition("close");
    await visitorWrites("طلبي الجديد بعد متأخر!");
    expect((await conversationOf("reopened"))?.status).toBe("active");
    expect(await pass()).toMatchObject({ claimed: 1, handedOff: 1 });
    expect(await conversationOf("reopened")).toMatchObject({
      status: "waiting",
      handlingMode: "human",
    });
    expect(await agentMessagesOf("reopened")).toHaveLength(2);
  }, 30_000);

  it("drops a deleted label from the triage rules, so the settings still save", async () => {
    const [vip] = await db
      .insert(label)
      .values({ workspaceId: orgA, name: "VIP" })
      .returning();
    const path = `/api/organizations/${orgA}/agents/${englishAgentId}`;
    const patch = (analysisSettings: unknown) =>
      request(owner, path, {
        method: "PATCH",
        body: JSON.stringify({ analysisSettings }),
      });
    const saved = async () =>
      (
        (await (await request(owner, path)).json()) as {
          agent: { analysisSettings: AgentAnalysisSettings };
        }
      ).agent.analysisSettings;
    expect(
      (
        await patch({
          fields: [],
          rules: [
            {
              field: "sentiment",
              equals: "negative",
              priority: "high",
              labelIds: [vip!.id],
            },
            { field: "topic", equals: "refund", labelIds: [vip!.id] },
          ],
          negativeSentimentHandoff: true,
        })
      ).status,
    ).toBe(200);

    const deleted = await request(
      owner,
      `/api/organizations/${orgA}/inbox/labels/${vip!.id}`,
      { method: "DELETE" },
    );
    expect(deleted.status).toBe(200);
    const after = await saved();
    expect(after.rules).toEqual([
      { field: "sentiment", equals: "negative", priority: "high" },
    ]);
    // Any other change saves (here: the sentiment handoff turned off).
    expect(
      (await patch({ ...after, negativeSentimentHandoff: false })).status,
    ).toBe(200);
    expect((await saved()).negativeSentimentHandoff).toBe(false);
    // Other agents' rules keep their own labels.
    const [arabic] = await db
      .select({ analysisSettings: agent.analysisSettings })
      .from(agent)
      .where(eq(agent.id, arabicAgentId));
    expect(arabic?.analysisSettings).toEqual(SETTINGS(lateLabelId));
  }, 30_000);
});
