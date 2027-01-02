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
  contact,
  conversation,
  lead,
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

/** What the chat's lead and contact hold. */
async function savedOf(id: string) {
  const leads = await db
    .select({ email: lead.email, phone: lead.phone })
    .from(lead)
    .where(and(eq(lead.workspaceId, orgId), eq(lead.conversationId, id)));
  const contacts = await db
    .select({ email: contact.email, phone: contact.phone })
    .from(contact)
    .innerJoin(conversation, eq(conversation.contactId, contact.id))
    .where(eq(conversation.id, id));
  return { leads, contacts };
}

/** A chat handed over outside business hours; `say` writes on in it. */
async function closedChat(first: string) {
  const res = await send(first);
  await res.text();
  const id = res.headers.get("X-Conversation-Id") ?? "";
  const token = res.headers.get("X-Visitor-Token") ?? "";
  const say = async (text: string) => {
    const next = await send(text, { id, token });
    expect(next.status).toBe(200);
    await next.text();
  };
  return { id, say };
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

  it("keeps the email and phone the customer leaves while they wait", async () => {
    const { id, say } = await closedChat("When do you open?");
    await say("My order number is 0512345678");
    expect(await savedOf(id)).toEqual({ leads: [], contacts: [] });

    await say("sara@example.com");
    await say("جوالي ٠٥٠ ١٢٣ ٤٥٦٧");
    // A typed phone is not proven, so it stays on the lead.
    const saved = {
      leads: [{ email: "sara@example.com", phone: "+966501234567" }],
      contacts: [{ email: "sara@example.com", phone: null }],
    };
    expect(await savedOf(id)).toEqual(saved);

    // Another one later does not replace the first.
    await say("or 0559876543, other@example.com");
    expect(await savedOf(id)).toEqual(saved);
  });

  it("keeps details left in the message that found the shop closed", async () => {
    const { id } = await closedChat("Call me on +971 50 123 4567");
    expect((await savedOf(id)).leads).toEqual([
      { email: null, phone: "+971501234567" },
    ]);
  });

  it("never replaces what staff or a form already saved", async () => {
    const { id, say } = await closedChat("When do you open?");
    const [known] = await db
      .insert(contact)
      .values({ workspaceId: orgId, email: "staff@example.com" })
      .returning({ id: contact.id });
    await db
      .update(conversation)
      .set({ contactId: known?.id })
      .where(eq(conversation.id, id));
    await db.insert(lead).values({
      workspaceId: orgId,
      agentId: found.id,
      conversationId: id,
      contactId: known?.id,
      visitorId: `vis_known_${RUN_ID}`,
      phone: "+966551112233",
      source: "widget",
    });
    await say("0501234567 or sara@example.com");
    expect(await savedOf(id)).toEqual({
      leads: [{ email: "sara@example.com", phone: "+966551112233" }],
      contacts: [{ email: "staff@example.com", phone: null }],
    });
  });

  it("saves nothing once a person answers", async () => {
    const { id, say } = await closedChat("When do you open?");
    await db
      .update(conversation)
      .set({ status: "human_handling" })
      .where(eq(conversation.id, id));
    await say("0501234567");
    expect((await savedOf(id)).leads).toEqual([]);
  });
});

describe("the closed line in the widget's settings", () => {
  const closedLine = async (language: string) => {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${found.id}/config`,
      { headers: { origin: SITE, "accept-language": language } },
    );
    expect(res.status).toBe(200);
    const { agent: shown } = (await res.json()) as {
      agent: { businessHoursStatus: unknown };
    };
    return shown.businessHoursStatus;
  };

  it("is in the visitor's language, in the words of the reply", async () => {
    await setAgent({ branding: { language: "en" } });
    expect(await closedLine("ar")).toEqual({
      isOpen: false,
      outOfHoursMessage: AR,
    });
    await setAgent({ branding: { language: "ar" } });
    expect(await closedLine("en")).toEqual({
      isOpen: false,
      outOfHoursMessage: EN,
    });
  });

  it("stays as the owner wrote it", async () => {
    await setAgent({
      businessHours: { ...CLOSED, outOfHoursMessage: "Back on Sunday" },
    });
    for (const language of ["ar", "en"]) {
      expect(await closedLine(language)).toEqual({
        isOpen: false,
        outOfHoursMessage: "Back on Sunday",
      });
    }
  });
});
