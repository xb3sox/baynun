/**
 * Issue #1061: the out-of-hours reply promises a follow-up, so the chat joins
 * the waiting list and staff are alerted, and the built-in text is in the
 * customer's language. Out of hours no model runs.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  conversation,
  message,
  notification,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { executeGroundedChatTurn } from "../modules/chat/service";

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.closed-example.com";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const EN =
  "We're closed right now. Leave your phone number or email and a teammate will get back to you.";
const AR =
  "نحن خارج أوقات العمل الآن. اترك رقم هاتفك أو بريدك الإلكتروني وسيتواصل معك أحد أعضاء فريقنا.";
const CLOSED = { enabled: true, timezone: "UTC", schedule: [] };

let ownerId: string;
let orgId: string;
let found: typeof agent.$inferSelect;

async function setAgent(patch: Partial<typeof agent.$inferInsert>) {
  const [row] = await db
    .update(agent)
    .set(patch)
    .where(eq(agent.id, found.id))
    .returning();
  if (!row) throw new Error("agent not found");
  found = row;
}

function send(content: string, session?: { id: string; token: string }) {
  return appRouter.request(`${ORIGIN}/api/widget/${found.id}/chat/stream`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: SITE,
      ...(session ? { "x-visitor-token": session.token } : {}),
    },
    body: JSON.stringify({
      ...(session ? { conversationId: session.id } : {}),
      locale: "en",
      messages: [{ role: "user", content }],
    }),
  });
}

async function stateOf(id: string) {
  const [conv] = await db
    .select({ status: conversation.status, mode: conversation.handlingMode })
    .from(conversation)
    .where(eq(conversation.id, id));
  const replies = await db
    .select({ content: message.content })
    .from(message)
    .where(and(eq(message.conversationId, id), eq(message.senderType, "agent")))
    .orderBy(asc(message.createdAt));
  const alerts = await db
    .select({ title: notification.title })
    .from(notification)
    .where(
      and(
        eq(notification.workspaceId, orgId),
        eq(notification.resourceRef, id),
      ),
    );
  return {
    ...conv,
    replies: replies.map((row) => row.content),
    alerts: alerts.map((row) => row.title),
  };
}

const waiting = (reply: string) => ({
  status: "waiting",
  mode: "human",
  replies: [reply],
  alerts: ["A conversation needs a person"],
});

beforeAll(async () => {
  const signUp = await auth.api.signUpEmail({
    body: {
      email: `closed-${RUN_ID}@example.com`,
      password: "TestPassword123!",
      name: "Closed Owner",
    },
  });
  ownerId = signUp.user.id;
  const org = await auth.api.createOrganization({
    body: { name: "Closed", slug: `closed-${RUN_ID}`, userId: ownerId },
  });
  if (!org) throw new Error("Failed to create test organization");
  orgId = org.id;
  const [created] = await db
    .insert(agent)
    .values({
      workspaceId: orgId,
      name: "Closed",
      slug: `closed-${RUN_ID}`,
      status: "active",
    })
    .returning();
  if (!created) throw new Error("agent insert failed");
  found = created;
  await db
    .insert(allowedDomain)
    .values({ agentId: found.id, domain: new URL(SITE).host });
}, 30_000);

beforeEach(() => setAgent({ businessHours: CLOSED, branding: null }));

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, orgId));
  await db.delete(user).where(inArray(user.id, [ownerId]));
});

describe("Issue #1061: a message outside business hours", () => {
  it.each([
    ["Arabic", "متى تفتحون؟", AR],
    ["Arabic in Latin letters", "kam el si3r?", AR],
    ["English", "When do you open?", EN],
  ])("in %s joins the waiting list with one alert", async (_, text, reply) => {
    const res = await send(text);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Out-Of-Hours")).toBe("true");
    // The widget shows the chat as waiting for a person.
    expect(res.headers.get("X-Escalated")).toBe("true");
    expect(await res.text()).toContain(reply);
    const id = res.headers.get("X-Conversation-Id") ?? "";
    expect(await stateOf(id)).toEqual(waiting(reply));

    // The next message neither promises nor alerts again.
    const token = res.headers.get("X-Visitor-Token") ?? "";
    expect((await send("0501234567", { id, token })).status).toBe(200);
    expect(await stateOf(id)).toEqual(waiting(reply));
  });

  it("without words answers in the agent's language", async () => {
    await setAgent({ branding: { language: "ar" } });
    const res = await send("0501234567 ?");
    expect(await res.text()).toContain(AR);
  });

  it("sends the business's own text as written", async () => {
    await setAgent({
      businessHours: { ...CLOSED, outOfHoursMessage: "Back on Sunday" },
    });
    const res = await send("متى تفتحون؟");
    expect(await res.text()).toContain("Back on Sunday");
    const id = res.headers.get("X-Conversation-Id") ?? "";
    expect(await stateOf(id)).toEqual(waiting("Back on Sunday"));
  });

  it("two messages at once promise and alert once", async () => {
    await setAgent({ businessHours: null });
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: orgId,
        agentId: found.id,
        visitorId: `vis_closed_${RUN_ID}`,
        channel: "widget",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    await setAgent({ businessHours: CLOSED });
    const turn = () =>
      executeGroundedChatTurn({
        foundAgent: found,
        workspaceId: orgId,
        visitorId: `vis_closed_${RUN_ID}`,
        channel: "widget",
        conversationId: conv.id,
        messages: [{ role: "user", content: "Hello?" }],
      });
    const responses = await Promise.all([turn(), turn()]);
    await Promise.all(responses.map((res) => res.text()));
    expect(await stateOf(conv.id)).toEqual(waiting(EN));
  });

  it("in the playground hands nothing to staff", async () => {
    const res = await executeGroundedChatTurn({
      foundAgent: found,
      workspaceId: orgId,
      visitorId: "",
      channel: "playground",
      messages: [{ role: "user", content: "Hello?" }],
    });
    expect(await res.text()).toContain(EN);
    const id = res.headers.get("X-Conversation-Id") ?? "";
    expect(await stateOf(id)).toEqual({
      status: "active",
      mode: "ai",
      replies: [EN],
      alerts: [],
    });
  });

  it("in Chatwoot goes to the Chatwoot agents, with one alert here", async () => {
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: orgId,
        agentId: found.id,
        visitorId: `vis_cw_${RUN_ID}`,
        channel: "chatwoot",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    const res = await executeGroundedChatTurn({
      foundAgent: found,
      workspaceId: orgId,
      visitorId: `vis_cw_${RUN_ID}`,
      channel: "chatwoot",
      conversationId: conv.id,
      messages: [{ role: "user", content: "Hello?" }],
    });
    await res.text();
    expect(await stateOf(conv.id)).toEqual({
      ...waiting(EN),
      status: "escalated",
    });
  });
});
