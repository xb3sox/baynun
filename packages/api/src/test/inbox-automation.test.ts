/**
 * Issue #479: inbox automation rules and macros. Rules are managed over HTTP
 * (`appRouter`, Better Auth sessions); events come from the database
 * triggers as real inbox writes happen, and the worker pass
 * (`processDueAutomationEvents`) runs them, scoped to the test workspaces.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  automationEvent,
  automationRule,
  automationRuleRun,
  cannedResponse,
  conversation,
  conversationLabel,
  inboxMacro,
  label,
  message,
  organization,
  user,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { recordVisitorMessage } from "../modules/escalation/handoff";
import {
  MAX_RULE_CHAIN,
  processAutomationEvent,
  processDueAutomationEvents,
  pruneAutomationRunLog,
} from "../modules/inbox/automation-worker";

import type { SelectAutomationEvent } from "@workspace/db/schema";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

interface Rule {
  id: string;
  name: string;
  enabled: boolean;
}

async function signIn(name: string): Promise<Actor> {
  const email = `automation-${name}-${RUN_ID}@example.com`;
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

const automation = (orgId: string) => `/api/organizations/${orgId}/automation`;
const inbox = (orgId: string) => `/api/organizations/${orgId}/inbox`;

let owner: Actor;
let admin: Actor;
let staff: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentClosed: string;
let agentB: string;
let vip: string;
let billing: string;
let labelB: string;
let thanks: string;
let teamA: string;
let teamB: string;

async function seedConversation(
  workspaceId: string,
  values: Partial<typeof conversation.$inferInsert> = {},
) {
  const status = values.status ?? "active";
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId: workspaceId === orgA ? agentA : agentB,
      visitorId: `vis-${crypto.randomUUID().slice(0, 8)}`,
      channel: "widget",
      handlingMode: status === "active" || status === "closed" ? "ai" : "human",
      ...values,
      status,
    })
    .returning();
  return row!;
}

function createRule(actor: Actor, body: Record<string, unknown>, orgId = orgA) {
  return json<{ rule: Rule }>(
    call(actor, "POST", `${automation(orgId)}/rules`, {
      name: `Rule ${crypto.randomUUID().slice(0, 6)}`,
      ...body,
    }),
    201,
  ).then((r) => r.rule);
}

/** Runs worker passes until the workspace's queue is empty. */
async function drain(workspaceId = orgA) {
  for (let pass = 0; pass < 20; pass += 1) {
    const result = await processDueAutomationEvents({ workspaceId });
    if (result.claimed === 0) return;
  }
  throw new Error("Automation queue did not drain");
}

async function read(id: string) {
  const [row] = await db
    .select({
      status: conversation.status,
      priority: conversation.priority,
      teamId: conversation.teamId,
      assignedUserId: conversation.assignedUserId,
    })
    .from(conversation)
    .where(eq(conversation.id, id));
  return row!;
}

async function labelsOf(conversationId: string) {
  const rows = await db
    .select({ labelId: conversationLabel.labelId })
    .from(conversationLabel)
    .where(eq(conversationLabel.conversationId, conversationId));
  return rows.map((r) => r.labelId).sort();
}

function runsOf(ruleId: string) {
  return db
    .select({
      conversationId: automationRuleRun.conversationId,
      status: automationRuleRun.status,
      results: automationRuleRun.results,
    })
    .from(automationRuleRun)
    .where(eq(automationRuleRun.ruleId, ruleId))
    .orderBy(asc(automationRuleRun.createdAt));
}

function queued(conversationId: string) {
  return db
    .select()
    .from(automationEvent)
    .where(eq(automationEvent.conversationId, conversationId));
}

describe("Issue #479: inbox automation rules and macros", () => {
  beforeAll(async () => {
    [owner, admin, staff, ownerB] = await Promise.all([
      signIn("owner"),
      signIn("admin"),
      signIn("staff"),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(owner, `automation-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `automation-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: admin.id, organizationId: orgA, role: "admin" },
    });
    await auth.api.addMember({
      body: { userId: staff.id, organizationId: orgA, role: "member" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "automation-a" },
        {
          workspaceId: orgA,
          name: "Closed",
          slug: "automation-closed",
          // Enabled with no open slot: always outside business hours.
          businessHours: { enabled: true, timezone: "UTC", schedule: [] },
        },
        { workspaceId: orgB, name: "B", slug: "automation-b" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentClosed = agents[1]!.id;
    agentB = agents[2]!.id;
    const labels = await db
      .insert(label)
      .values([
        { workspaceId: orgA, name: "VIP" },
        { workspaceId: orgA, name: "Billing" },
        { workspaceId: orgB, name: "B only" },
      ])
      .returning();
    vip = labels[0]!.id;
    billing = labels[1]!.id;
    labelB = labels[2]!.id;
    const [canned] = await db
      .insert(cannedResponse)
      .values({
        workspaceId: orgA,
        title: "Thanks",
        body: "Thanks, we are on it.",
      })
      .returning();
    thanks = canned!.id;
    teamA = (
      await json<{ id: string }>(
        call(owner, "POST", "/api/auth/organization/create-team", {
          name: "Support",
          organizationId: orgA,
        }),
        200,
      )
    ).id;
    teamB = (
      await json<{ id: string }>(
        call(ownerB, "POST", "/api/auth/organization/create-team", {
          name: "Support B",
          organizationId: orgB,
        }),
        200,
      )
    ).id;
  }, 60_000);

  afterEach(async () => {
    await db
      .delete(automationRule)
      .where(inArray(automationRule.workspaceId, [orgA, orgB]));
    await db
      .delete(automationEvent)
      .where(inArray(automationEvent.workspaceId, [orgA, orgB]));
  });

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("owners and admins manage rules; members cannot; ids must be the workspace's", async () => {
    const body = {
      name: "Tag billing",
      event: "message_received",
      conditions: [{ type: "text_contains", values: ["invoice"] }],
      actions: [{ type: "add_label", labelId: billing }],
    };
    const denied = await call(staff, "POST", `${automation(orgA)}/rules`, body);
    expect(denied.status).toBe(403);
    expect((await call(staff, "GET", `${automation(orgA)}/rules`)).status).toBe(
      403,
    );
    // Another workspace's owner is refused outright.
    expect(
      (await call(ownerB, "POST", `${automation(orgA)}/rules`, body)).status,
    ).toBe(403);

    // Ids from another workspace are refused at save time.
    const foreign = await json<{ code: string }>(
      call(admin, "POST", `${automation(orgA)}/rules`, {
        ...body,
        actions: [{ type: "add_label", labelId: labelB }],
      }),
      422,
    );
    expect(foreign.code).toBe("automation.invalid_reference");
    await json(
      call(admin, "POST", `${automation(orgA)}/rules`, {
        ...body,
        actions: [{ type: "assign_team", teamId: teamB }],
      }),
      422,
    );
    await json(
      call(admin, "POST", `${automation(orgA)}/rules`, {
        ...body,
        actions: [{ type: "assign_user", userId: ownerB.id }],
      }),
      422,
    );

    const rule = await createRule(admin, body);
    expect(rule).toMatchObject({ name: "Tag billing", enabled: true });
    await json(call(owner, "POST", `${automation(orgA)}/rules`, body), 409);

    const { rules } = await json<{ rules: Rule[] }>(
      call(owner, "GET", `${automation(orgA)}/rules`),
      200,
    );
    expect(rules.map((r) => r.id)).toEqual([rule.id]);

    const disabled = await json<{ rule: Rule }>(
      call(owner, "PATCH", `${automation(orgA)}/rules/${rule.id}`, {
        enabled: false,
      }),
      200,
    );
    expect(disabled.rule.enabled).toBe(false);
    // Another workspace cannot see, edit or delete it.
    expect(
      (
        await call(ownerB, "PATCH", `${automation(orgB)}/rules/${rule.id}`, {
          enabled: true,
        })
      ).status,
    ).toBe(404);
    expect(
      (await call(ownerB, "DELETE", `${automation(orgB)}/rules/${rule.id}`))
        .status,
    ).toBe(404);

    await json(
      call(owner, "DELETE", `${automation(orgA)}/rules/${rule.id}`),
      200,
    );
    const audit = await db
      .select({ action: auditEvent.action, diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.resourceId, rule.id),
        ),
      );
    // Every entry says which rule it was, switching it off too.
    for (const { diff } of audit) {
      expect(diff).toMatchObject({ name: "Tag billing" });
    }
    expect(audit.map((a) => a.action).sort()).toEqual([
      "automation_rule.create",
      "automation_rule.delete",
      "automation_rule.update",
    ]);
  });

  it("queues events only while an enabled rule listens for them", async () => {
    const before = await seedConversation(orgA);
    expect(await queued(before.id)).toEqual([]);

    const rule = await createRule(owner, {
      event: "conversation_created",
      actions: [{ type: "add_label", labelId: vip }],
      enabled: false,
    });
    expect(await queued((await seedConversation(orgA)).id)).toEqual([]);

    await json(
      call(owner, "PATCH", `${automation(orgA)}/rules/${rule.id}`, {
        enabled: true,
      }),
      200,
    );
    const after = await seedConversation(orgA);
    expect(await queued(after.id)).toHaveLength(1);
    await drain();
    expect(await labelsOf(after.id)).toEqual([vip]);
    // A finished event leaves the queue; the run log keeps what happened.
    expect(await queued(after.id)).toEqual([]);
    expect(await runsOf(rule.id)).toEqual([
      {
        conversationId: after.id,
        status: "succeeded",
        results: [{ type: "add_label", outcome: "applied" }],
      },
    ]);
  });

  it("condition: channel", async () => {
    const rule = await createRule(owner, {
      event: "conversation_created",
      conditions: [{ type: "channel", channels: ["whatsapp", "email"] }],
      actions: [{ type: "set_priority", priority: "high" }],
    });
    const widget = await seedConversation(orgA, { channel: "widget" });
    const email = await seedConversation(orgA, { channel: "email" });
    await drain();
    expect((await read(widget.id)).priority).toBe("normal");
    expect((await read(email.id)).priority).toBe("high");
    expect((await runsOf(rule.id)).map((r) => r.conversationId)).toEqual([
      email.id,
    ]);
  });

  it("condition: label (a label added is a conversation update)", async () => {
    await createRule(owner, {
      event: "conversation_updated",
      conditions: [{ type: "label", labelIds: [vip] }],
      actions: [{ type: "set_priority", priority: "urgent" }],
    });
    const tagged = await seedConversation(orgA);
    const other = await seedConversation(orgA);
    await json(
      call(staff, "POST", `${inbox(orgA)}/conversations/${tagged.id}/labels`, {
        labelId: vip,
      }),
      200,
    );
    await json(
      call(staff, "POST", `${inbox(orgA)}/conversations/${other.id}/labels`, {
        labelId: billing,
      }),
      200,
    );
    await drain();
    expect((await read(tagged.id)).priority).toBe("urgent");
    expect((await read(other.id)).priority).toBe("normal");
  });

  it("condition: priority (on a received message)", async () => {
    await createRule(owner, {
      event: "message_received",
      conditions: [{ type: "priority", priorities: ["urgent", "high"] }],
      actions: [{ type: "add_label", labelId: vip }],
    });
    const high = await seedConversation(orgA, { priority: "high" });
    const low = await seedConversation(orgA, { priority: "low" });
    for (const row of [high, low]) {
      await recordVisitorMessage({
        workspaceId: orgA,
        conversationId: row.id,
        content: "hello",
      });
    }
    await drain();
    expect(await labelsOf(high.id)).toEqual([vip]);
    expect(await labelsOf(low.id)).toEqual([]);
  });

  it("condition: text contains (Arabic letter variants fold)", async () => {
    await createRule(owner, {
      event: "message_received",
      conditions: [{ type: "text_contains", values: ["refund", "استرجاع"] }],
      actions: [{ type: "add_label", labelId: billing }],
    });
    const arabic = await seedConversation(orgA);
    const english = await seedConversation(orgA);
    const other = await seedConversation(orgA);
    const say = (id: string, content: string) =>
      recordVisitorMessage({ workspaceId: orgA, conversationId: id, content });
    await say(arabic.id, "أريد إسترجاع المبلغ");
    await say(english.id, "I want a REFUND please");
    await say(other.id, "What are your hours?");
    await drain();
    expect(await labelsOf(arabic.id)).toEqual([billing]);
    expect(await labelsOf(english.id)).toEqual([billing]);
    expect(await labelsOf(other.id)).toEqual([]);
  });

  it("condition: business hours (the agent's own setting)", async () => {
    const outside = await createRule(owner, {
      event: "message_received",
      conditions: [{ type: "business_hours", within: false }],
      actions: [{ type: "send_canned_reply", cannedResponseId: thanks }],
    });
    const closed = await seedConversation(orgA, { agentId: agentClosed });
    const open = await seedConversation(orgA, { agentId: agentA });
    for (const row of [closed, open]) {
      await recordVisitorMessage({
        workspaceId: orgA,
        conversationId: row.id,
        content: "anyone there?",
      });
    }
    await drain();
    expect((await runsOf(outside.id)).map((r) => r.conversationId)).toEqual([
      closed.id,
    ]);
    const replies = await db
      .select({
        senderType: message.senderType,
        content: message.content,
        deliveryStatus: message.deliveryStatus,
      })
      .from(message)
      .where(
        and(
          eq(message.conversationId, closed.id),
          eq(message.senderType, "agent"),
        ),
      );
    expect(replies).toEqual([
      {
        senderType: "agent",
        content: "Thanks, we are on it.",
        deliveryStatus: "sent",
      },
    ]);
  });

  it("actions: assign team and person, set priority, resolve, hand to human", async () => {
    const ruleA = await createRule(owner, {
      event: "conversation_created",
      conditions: [{ type: "channel", channels: ["hosted"] }],
      actions: [
        { type: "handoff" },
        { type: "assign_team", teamId: teamA },
        { type: "assign_user", userId: staff.id },
        { type: "set_priority", priority: "low" },
      ],
    });
    const ruleB = await createRule(owner, {
      event: "conversation_created",
      conditions: [{ type: "channel", channels: ["api"] }],
      actions: [{ type: "resolve" }],
    });
    const routed = await seedConversation(orgA, { channel: "hosted" });
    const resolved = await seedConversation(orgA, { channel: "api" });
    await drain();
    expect(await read(routed.id)).toEqual({
      status: "waiting",
      priority: "low",
      teamId: teamA,
      assignedUserId: staff.id,
    });
    expect((await read(resolved.id)).status).toBe("closed");
    expect((await runsOf(ruleA.id))[0]?.results).toEqual([
      { type: "handoff", outcome: "applied" },
      { type: "assign_team", outcome: "applied" },
      { type: "assign_user", outcome: "applied" },
      { type: "set_priority", outcome: "applied" },
    ]);
    expect((await runsOf(ruleB.id))[0]?.status).toBe("succeeded");

    // Changes are audited as the system, naming the rule.
    const audit = await db
      .select({
        action: auditEvent.action,
        actorType: auditEvent.actorType,
        diff: auditEvent.diff,
      })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.resourceId, routed.id),
          eq(auditEvent.action, "conversation.assign"),
        ),
      );
    expect(audit).toEqual([
      {
        action: "conversation.assign",
        actorType: "system",
        diff: expect.objectContaining({ automation: { ruleId: ruleA.id } }),
      },
    ]);
  });

  it("canned reply respects the WhatsApp 24-hour window", async () => {
    const rule = await createRule(owner, {
      event: "conversation_updated",
      conditions: [{ type: "channel", channels: ["whatsapp"] }],
      actions: [
        { type: "send_canned_reply", cannedResponseId: thanks },
        { type: "add_label", labelId: vip },
      ],
    });
    const thread = `wa:conn-${RUN_ID}:contact`;
    // No customer message yet: the window is closed.
    const stale = await seedConversation(orgA, {
      channel: "whatsapp",
      visitorId: `${thread}-1`,
    });
    const fresh = await seedConversation(orgA, {
      channel: "whatsapp",
      visitorId: `${thread}-2`,
    });
    await db.insert(message).values({
      conversationId: fresh.id,
      senderType: "visitor",
      content: "hi",
    });
    for (const row of [stale, fresh]) {
      await db
        .update(conversation)
        .set({ priority: "high" })
        .where(eq(conversation.id, row.id));
    }
    await drain();
    const runs = await runsOf(rule.id);
    expect(runs.find((r) => r.conversationId === stale.id)).toMatchObject({
      status: "partial",
      results: [
        {
          type: "send_canned_reply",
          outcome: "skipped",
          code: "whatsapp.outside_service_window",
        },
        { type: "add_label", outcome: "applied" },
      ],
    });
    // The skipped reply left nothing behind; the label still applied.
    const staleReplies = await db
      .select({ id: message.id })
      .from(message)
      .where(
        and(
          eq(message.conversationId, stale.id),
          eq(message.senderType, "agent"),
        ),
      );
    expect(staleReplies).toEqual([]);
    expect(await labelsOf(stale.id)).toEqual([vip]);

    expect(runs.find((r) => r.conversationId === fresh.id)?.status).toBe(
      "succeeded",
    );
    const [queuedReply] = await db
      .select({ id: message.id, deliveryStatus: message.deliveryStatus })
      .from(message)
      .where(
        and(
          eq(message.conversationId, fresh.id),
          eq(message.senderType, "agent"),
        ),
      );
    expect(queuedReply?.deliveryStatus).toBe("pending");
    const jobs = await db
      .select({ id: whatsappSendJob.id })
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, queuedReply!.id));
    expect(jobs).toHaveLength(1);
  });

  it("skips an action whose target was deleted and still runs the rest", async () => {
    const [temp] = await db
      .insert(label)
      .values({ workspaceId: orgA, name: `Temp ${RUN_ID}` })
      .returning();
    const rule = await createRule(owner, {
      event: "conversation_created",
      actions: [
        { type: "add_label", labelId: temp!.id },
        { type: "set_priority", priority: "urgent" },
      ],
    });
    await db.delete(label).where(eq(label.id, temp!.id));
    const row = await seedConversation(orgA);
    await drain();
    expect((await read(row.id)).priority).toBe("urgent");
    expect((await runsOf(rule.id))[0]).toMatchObject({
      status: "partial",
      results: [
        {
          type: "add_label",
          outcome: "skipped",
          code: "automation.label_not_found",
        },
        { type: "set_priority", outcome: "applied" },
      ],
    });
  });

  it("loop guard: a rule's own actions never retrigger it", async () => {
    // Every update raises a new update: without the guard this never ends.
    const self = await createRule(owner, {
      event: "conversation_updated",
      actions: [{ type: "set_priority", priority: "urgent" }],
    });
    const row = await seedConversation(orgA);
    await json(
      call(staff, "PATCH", `${inbox(orgA)}/conversations/${row.id}`, {
        priority: "low",
      }),
      200,
    );
    await drain();
    expect((await read(row.id)).priority).toBe("urgent");
    // Ran once, on the staff change: its own change named it and was skipped.
    expect(await runsOf(self.id)).toHaveLength(1);
    expect(await queued(row.id)).toEqual([]);
  });

  it("loop guard: two rules undoing each other stop", async () => {
    const up = await createRule(owner, {
      event: "conversation_updated",
      conditions: [{ type: "priority", priorities: ["low"] }],
      actions: [{ type: "set_priority", priority: "high" }],
    });
    const down = await createRule(owner, {
      event: "conversation_updated",
      conditions: [{ type: "priority", priorities: ["high"] }],
      actions: [{ type: "set_priority", priority: "low" }],
    });
    const row = await seedConversation(orgA);
    await db
      .update(conversation)
      .set({ priority: "low" })
      .where(eq(conversation.id, row.id));
    await drain();
    // The staff change runs up (-> high), then down (-> low). Each rule acts
    // once per staff change: the changes they cause run neither again.
    expect(await runsOf(up.id)).toHaveLength(1);
    expect(await runsOf(down.id)).toHaveLength(1);
    expect((await read(row.id)).priority).toBe("low");
    expect(await queued(row.id)).toEqual([]);
    expect(MAX_RULE_CHAIN).toBeGreaterThan(1);
  });

  it("loop guard: a rule acts once per change, not again on other rules' changes", async () => {
    const urgent = { type: "set_priority", priority: "urgent" } as const;
    const reply = {
      type: "send_canned_reply",
      cannedResponseId: thanks,
    } as const;
    // Rule order must not matter: the state rule first, then last.
    for (const actions of [
      [urgent, reply],
      [reply, urgent],
    ]) {
      const rules: Rule[] = [];
      for (const action of actions) {
        rules.push(
          await createRule(owner, {
            event: "conversation_updated",
            conditions:
              action.type === "send_canned_reply"
                ? [{ type: "channel", channels: ["whatsapp"] }]
                : [],
            actions: [action],
          }),
        );
      }
      const row = await seedConversation(orgA, {
        channel: "whatsapp",
        visitorId: `wa:conn-${RUN_ID}:once-${actions[0]!.type}`,
      });
      // The customer wrote: the 24-hour window is open.
      await db.insert(message).values({
        conversationId: row.id,
        senderType: "visitor",
        content: "hi",
      });
      // Staff adds a label: one change, so one reply.
      await db
        .insert(conversationLabel)
        .values({ conversationId: row.id, labelId: vip, workspaceId: orgA });
      await drain();
      expect((await read(row.id)).priority).toBe("urgent");
      const replies = await db
        .select({ id: message.id })
        .from(message)
        .where(
          and(
            eq(message.conversationId, row.id),
            eq(message.senderType, "agent"),
          ),
        );
      expect(replies).toHaveLength(1);
      for (const rule of rules) expect(await runsOf(rule.id)).toHaveLength(1);
      expect(await queued(row.id)).toEqual([]);
      await db.delete(automationRule).where(
        inArray(
          automationRule.id,
          rules.map((r) => r.id),
        ),
      );
    }
  });

  it("loop guard: once per change holds when a caused event runs before its root", async () => {
    const urgent = await createRule(owner, {
      event: "conversation_updated",
      actions: [{ type: "set_priority", priority: "urgent" }],
    });
    const tag = await createRule(owner, {
      event: "conversation_updated",
      actions: [{ type: "add_label", labelId: billing }],
    });
    const row = await seedConversation(orgA);
    await db
      .update(conversation)
      .set({ priority: "low" })
      .where(eq(conversation.id, row.id));
    const [root] = (await queued(row.id)) as SelectAutomationEvent[];
    // Another worker takes a change urgent caused before root finishes.
    const caused = {
      ...root!,
      id: crypto.randomUUID(),
      rootEventId: root!.id,
      ruleChain: [urgent.id],
    };
    expect(await processAutomationEvent(caused)).toBe(1);
    // Only urgent runs on root: tag already acted on this change.
    expect(await processAutomationEvent(root!)).toBe(1);
    await drain();
    expect(await runsOf(urgent.id)).toHaveLength(1);
    expect(await runsOf(tag.id)).toHaveLength(1);
    expect(await queued(row.id)).toEqual([]);
  });

  it("is idempotent per event: a retried event never runs a rule twice", async () => {
    const rule = await createRule(owner, {
      event: "message_received",
      actions: [{ type: "send_canned_reply", cannedResponseId: thanks }],
    });
    const row = await seedConversation(orgA);
    await recordVisitorMessage({
      workspaceId: orgA,
      conversationId: row.id,
      content: "hello",
    });
    const [event] = await queued(row.id);
    expect(event).toBeDefined();
    // A worker that crashed after running the rules but before finishing
    // the event: the next attempt runs nothing again.
    expect(await processAutomationEvent(event as SelectAutomationEvent)).toBe(
      1,
    );
    expect(await processAutomationEvent(event as SelectAutomationEvent)).toBe(
      0,
    );
    await drain();
    expect(await runsOf(rule.id)).toHaveLength(1);
    const replies = await db
      .select({ id: message.id })
      .from(message)
      .where(
        and(
          eq(message.conversationId, row.id),
          eq(message.senderType, "agent"),
        ),
      );
    expect(replies).toHaveLength(1);
  });

  it("caps how many rules may chain", async () => {
    const rule = await createRule(owner, {
      event: "message_received",
      actions: [{ type: "add_label", labelId: vip }],
    });
    const row = await seedConversation(orgA);
    await recordVisitorMessage({
      workspaceId: orgA,
      conversationId: row.id,
      content: "hello",
    });
    const [event] = (await queued(row.id)) as SelectAutomationEvent[];
    const deep = {
      ...event!,
      ruleChain: Array.from({ length: MAX_RULE_CHAIN }, (_, i) => `r${i}`),
    };
    expect(await processAutomationEvent(deep)).toBe(0);
    expect(await runsOf(rule.id)).toEqual([]);
    await drain();
    expect(await runsOf(rule.id)).toHaveLength(1);
  });

  it("one transaction changing several fields is one update event", async () => {
    const rule = await createRule(owner, {
      event: "conversation_updated",
      actions: [{ type: "add_label", labelId: billing }],
    });
    const row = await seedConversation(orgA);
    await db.transaction(async (tx) => {
      await tx
        .update(conversation)
        .set({ priority: "high" })
        .where(eq(conversation.id, row.id));
      await tx
        .insert(conversationLabel)
        .values({ conversationId: row.id, labelId: vip, workspaceId: orgA });
      await tx
        .update(conversation)
        .set({ teamId: teamA })
        .where(eq(conversation.id, row.id));
    });
    expect(await queued(row.id)).toHaveLength(1);
    await drain();
    expect(await runsOf(rule.id)).toHaveLength(1);
  });

  it("macros: admins save them, any member runs them on a thread", async () => {
    const denied = await call(staff, "POST", `${automation(orgA)}/macros`, {
      name: "Escalate billing",
      actions: [{ type: "add_label", labelId: billing }],
    });
    expect(denied.status).toBe(403);
    const { macro } = await json<{ macro: { id: string } }>(
      call(admin, "POST", `${automation(orgA)}/macros`, {
        name: `Billing ${RUN_ID}`,
        actions: [
          { type: "add_label", labelId: billing },
          { type: "set_priority", priority: "high" },
          { type: "assign_user", userId: staff.id },
          { type: "send_canned_reply", cannedResponseId: thanks },
        ],
      }),
      201,
    );
    const { macros } = await json<{ macros: { id: string }[] }>(
      call(staff, "GET", `${automation(orgA)}/macros`),
      200,
    );
    expect(macros.map((m) => m.id)).toContain(macro.id);

    const waiting = await seedConversation(orgA, { status: "waiting" });
    const res = await json<{
      status: string;
      results: unknown[];
      conversation: { id: string; priority: string };
    }>(
      call(staff, "POST", `${automation(orgA)}/macros/${macro.id}/run`, {
        conversationId: waiting.id,
      }),
      200,
    );
    expect(res.status).toBe("succeeded");
    expect(res.results).toEqual([
      { type: "add_label", outcome: "applied" },
      { type: "set_priority", outcome: "applied" },
      { type: "assign_user", outcome: "applied" },
      { type: "send_canned_reply", outcome: "applied" },
    ]);
    expect(res.conversation).toMatchObject({
      id: waiting.id,
      priority: "high",
    });
    // The reply is the staff member's own (the waiting thread was taken over).
    const [reply] = await db
      .select({ senderType: message.senderType, senderRef: message.senderRef })
      .from(message)
      .where(
        and(
          eq(message.conversationId, waiting.id),
          eq(message.senderType, "human"),
        ),
      );
    expect(reply).toEqual({ senderType: "human", senderRef: staff.id });
    expect((await read(waiting.id)).status).toBe("human_handling");
    const audit = await db
      .select({ actorId: auditEvent.actorId, diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.resourceId, waiting.id),
          eq(auditEvent.action, "conversation.label_add"),
        ),
      );
    expect(audit).toEqual([
      {
        actorId: staff.id,
        diff: expect.objectContaining({ automation: { macroId: macro.id } }),
      },
    ]);

    // An AI-handled thread: the reply is refused, the rest still applies.
    const active = await seedConversation(orgA);
    const partial = await json<{ status: string; results: unknown[] }>(
      call(staff, "POST", `${automation(orgA)}/macros/${macro.id}/run`, {
        conversationId: active.id,
      }),
      200,
    );
    expect(partial.status).toBe("partial");
    expect(partial.results.at(-1)).toEqual({
      type: "send_canned_reply",
      outcome: "skipped",
      code: "conversation.not_human_handled",
    });

    // A child ticket (#518) is internal: no reply to the customer from it.
    const parent = await seedConversation(orgA);
    const child = await seedConversation(orgA, {
      parentConversationId: parent.id,
      status: "human_handling",
    });
    const onChild = await json<{ status: string; results: unknown[] }>(
      call(staff, "POST", `${automation(orgA)}/macros/${macro.id}/run`, {
        conversationId: child.id,
      }),
      200,
    );
    expect(onChild.results.at(-1)).toEqual({
      type: "send_canned_reply",
      outcome: "skipped",
      code: "conversation.child_ticket",
    });
  });

  it("tenancy: rules, events and macros stay in their workspace", async () => {
    const ruleB = await createRule(
      ownerB,
      {
        event: "conversation_created",
        actions: [{ type: "set_priority", priority: "urgent" }],
      },
      orgB,
    );
    const rowA = await seedConversation(orgA);
    const rowB = await seedConversation(orgB);
    // A has no rule for this event: nothing queued there.
    expect(await queued(rowA.id)).toEqual([]);
    await drain(orgA);
    await drain(orgB);
    expect((await read(rowA.id)).priority).toBe("normal");
    expect((await read(rowB.id)).priority).toBe("urgent");
    expect((await runsOf(ruleB.id)).map((r) => r.conversationId)).toEqual([
      rowB.id,
    ]);

    // B's run log is not readable through A, nor A's rules by B.
    expect(
      (await call(owner, "GET", `${automation(orgA)}/rules/${ruleB.id}/runs`))
        .status,
    ).toBe(404);
    expect((await call(owner, "GET", `${automation(orgB)}/rules`)).status).toBe(
      403,
    );

    // A's macro never runs on B's conversation, nor B's on A's.
    const [macroA] = await db
      .insert(inboxMacro)
      .values({
        workspaceId: orgA,
        name: `Tenancy ${RUN_ID}`,
        actions: [{ type: "set_priority", priority: "low" }],
      })
      .returning();
    await json(
      call(owner, "POST", `${automation(orgA)}/macros/${macroA!.id}/run`, {
        conversationId: rowB.id,
      }),
      404,
    );
    await json(
      call(ownerB, "POST", `${automation(orgB)}/macros/${macroA!.id}/run`, {
        conversationId: rowB.id,
      }),
      404,
    );
    expect(
      (
        await call(
          ownerB,
          "POST",
          `${automation(orgA)}/macros/${macroA!.id}/run`,
          {
            conversationId: rowA.id,
          },
        )
      ).status,
    ).toBe(403);
    expect((await read(rowB.id)).priority).toBe("urgent");
    expect((await read(rowA.id)).priority).toBe("normal");

    // A rule row naming another workspace's label (bypassing the API) is
    // still refused when it runs.
    const [planted] = await db
      .insert(automationRule)
      .values({
        workspaceId: orgA,
        name: `Planted ${RUN_ID}`,
        event: "conversation_created",
        actions: [
          { type: "add_label", labelId: labelB },
          { type: "assign_team", teamId: teamB },
        ],
      })
      .returning();
    const victim = await seedConversation(orgA);
    await drain();
    expect(await labelsOf(victim.id)).toEqual([]);
    expect((await read(victim.id)).teamId).toBeNull();
    expect((await runsOf(planted!.id))[0]).toMatchObject({
      status: "failed",
      results: [
        { outcome: "skipped", code: "automation.label_not_found" },
        { outcome: "skipped", code: "automation.team_not_found" },
      ],
    });
  });

  it("lists a rule's run log for admins", async () => {
    const rule = await createRule(owner, {
      event: "conversation_created",
      actions: [{ type: "set_priority", priority: "low" }],
    });
    const row = await seedConversation(orgA);
    await drain();
    const { runs } = await json<{
      runs: { conversationId: string; status: string }[];
    }>(call(admin, "GET", `${automation(orgA)}/rules/${rule.id}/runs`), 200);
    expect(runs).toEqual([
      expect.objectContaining({ conversationId: row.id, status: "succeeded" }),
    ]);
    expect(
      (await call(staff, "GET", `${automation(orgA)}/rules/${rule.id}/runs`))
        .status,
    ).toBe(403);
    const count = await db.execute(
      sql`select count(*)::int as n from automation_rule_run where rule_id = ${rule.id}`,
    );
    expect(count).toEqual([{ n: 1 }]);
  });

  it("prunes runs and failed events past the retention window", async () => {
    const rule = await createRule(owner, {
      event: "conversation_created",
      actions: [{ type: "resolve" }],
      enabled: false,
    });
    const row = await seedConversation(orgA);
    const old = sql`now() - interval '40 days'`;
    const [oldRun, newRun] = await db
      .insert(automationRuleRun)
      .values([
        {
          workspaceId: orgA,
          ruleId: rule.id,
          eventId: `old-${RUN_ID}`,
          rootEventId: `old-${RUN_ID}`,
          conversationId: row.id,
          event: "conversation_created",
          status: "succeeded",
          results: [],
          createdAt: old,
        },
        {
          workspaceId: orgA,
          ruleId: rule.id,
          eventId: `new-${RUN_ID}`,
          rootEventId: `new-${RUN_ID}`,
          conversationId: row.id,
          event: "conversation_created",
          status: "succeeded",
          results: [],
        },
      ])
      .returning({ id: automationRuleRun.id });
    const [oldFailed, newFailed, oldPending] = await db
      .insert(automationEvent)
      .values([
        {
          workspaceId: orgA,
          conversationId: row.id,
          messageId: null,
          event: "conversation_updated",
          status: "failed",
          createdAt: old,
          txId: 1,
        },
        {
          workspaceId: orgA,
          conversationId: row.id,
          event: "conversation_updated",
          status: "failed",
          txId: 2,
        },
        {
          workspaceId: orgA,
          conversationId: row.id,
          event: "conversation_updated",
          // Far in the future: no pass claims it during this test.
          nextAttemptAt: sql`now() + interval '1 day'`,
          createdAt: old,
          txId: 3,
        },
      ])
      .returning({ id: automationEvent.id });

    expect(await pruneAutomationRunLog({ workspaceId: orgA })).toBe(2);

    const runIds = (
      await db
        .select({ id: automationRuleRun.id })
        .from(automationRuleRun)
        .where(inArray(automationRuleRun.id, [oldRun!.id, newRun!.id]))
    ).map((r) => r.id);
    expect(runIds).toEqual([newRun!.id]);
    const eventIds = (
      await db
        .select({ id: automationEvent.id })
        .from(automationEvent)
        .where(
          inArray(automationEvent.id, [
            oldFailed!.id,
            newFailed!.id,
            oldPending!.id,
          ]),
        )
    ).map((r) => r.id);
    // A pending event is never pruned, however old.
    expect(eventIds.sort()).toEqual([newFailed!.id, oldPending!.id].sort());
    await db
      .delete(automationEvent)
      .where(inArray(automationEvent.id, [newFailed!.id, oldPending!.id]));
  });
});
