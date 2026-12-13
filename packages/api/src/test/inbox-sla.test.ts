/**
 * Issue #521: inbox SLA policies with business hours. Real HTTP calls through
 * `appRouter` with Better Auth sessions for the policy API, the inbox list
 * and the reports; the handoff transitions the chat pipeline runs; and the
 * alert sweep driven on a fake clock (`now` passed in, timestamps fixed).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  conversation,
  conversationLabel,
  conversationSla,
  label,
  message,
  notification,
  organization,
  slaEvent,
  slaPolicy,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { transitionConversation } from "../modules/escalation/handoff";
import { attachSla, startSlaCycle, sweepSla } from "../modules/inbox/sla";

import type { AgentBusinessHours } from "@workspace/db/schema";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const MIN = 60_000;
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

interface PolicyBody {
  id: string;
  name: string;
  enabled: boolean;
  firstResponseMinutes: number | null;
  nextResponseMinutes: number | null;
  resolutionMinutes: number | null;
  businessHoursOnly: boolean;
  priorities: string[];
  channels: string[];
  labelIds: string[];
  position: number;
}

interface SlaView {
  policyName: string;
  current: {
    target: string;
    state: string;
    dueAt: string | null;
    remainingMs: number | null;
    paused: boolean;
  } | null;
}

async function signIn(name: string): Promise<Actor> {
  const email = `sla-${name}-${RUN_ID}@example.com`;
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

function call(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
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

const policies = (orgId: string) => `/api/organizations/${orgId}/sla-policies`;
const inbox = (orgId: string) => `/api/organizations/${orgId}/inbox`;

/** Riyadh wall time (UTC+3, no DST) as an instant. */
const ksa = (local: string) => new Date(`${local}+03:00`);

/** Sunday..Thursday 09:00-17:00, Asia/Riyadh. */
const SAUDI_HOURS: AgentBusinessHours = {
  enabled: true,
  timezone: "Asia/Riyadh",
  schedule: [0, 1, 2, 3, 4].map((dayOfWeek) => ({
    dayOfWeek,
    startTime: "09:00",
    endTime: "17:00",
  })),
};

let owner: Actor;
let admin: Actor;
let staff: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentHoursA: string;
let agentB: string;
let vipLabel: string;
let labelB: string;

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

async function cyclesOf(conversationId: string) {
  return db
    .select()
    .from(conversationSla)
    .where(eq(conversationSla.conversationId, conversationId))
    .orderBy(conversationSla.startedAt);
}

async function eventsOf(cycleId: string) {
  return db
    .select({
      target: slaEvent.target,
      kind: slaEvent.kind,
      targetStartedAt: slaEvent.targetStartedAt,
    })
    .from(slaEvent)
    .where(eq(slaEvent.conversationSlaId, cycleId))
    .orderBy(slaEvent.createdAt, slaEvent.kind);
}

async function slaNotifications(conversationId: string) {
  return db
    .select({ title: notification.title, body: notification.body })
    .from(notification)
    .where(eq(notification.resourceRef, conversationId))
    .orderBy(notification.createdAt);
}

const escalate = (workspaceId: string, conversationId: string) =>
  transitionConversation({
    workspaceId,
    conversationId,
    event: "escalate",
    actor: { type: "system" },
    reason: "visitor asked",
  });

describe("Issue #521: inbox SLA policies", () => {
  beforeAll(async () => {
    [owner, admin, staff, ownerB] = await Promise.all([
      signIn("owner"),
      signIn("admin"),
      signIn("staff"),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(owner, `sla-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `sla-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: admin.id, organizationId: orgA, role: "admin" },
    });
    await auth.api.addMember({
      body: { userId: staff.id, organizationId: orgA, role: "member" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "sla-a" },
        {
          workspaceId: orgA,
          name: "A hours",
          slug: "sla-a-hours",
          businessHours: SAUDI_HOURS,
        },
        { workspaceId: orgB, name: "B", slug: "sla-b" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentHoursA = agents[1]!.id;
    agentB = agents[2]!.id;
    const labels = await db
      .insert(label)
      .values([
        { workspaceId: orgA, name: "VIP" },
        { workspaceId: orgB, name: "B only" },
      ])
      .returning();
    vipLabel = labels[0]!.id;
    labelB = labels[1]!.id;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("owners and admins define policies; members read them; validation holds", async () => {
    const vip = await json<{ policy: PolicyBody }>(
      call(admin, "POST", policies(orgA), {
        name: "VIP",
        firstResponseMinutes: 60,
        nextResponseMinutes: 30,
        resolutionMinutes: 480,
        labelIds: [vipLabel],
        position: 0,
      }),
      201,
    );
    expect(vip.policy).toMatchObject({
      name: "VIP",
      enabled: true,
      businessHoursOnly: true,
      labelIds: [vipLabel],
      priorities: [],
      channels: [],
    });
    await json(
      call(owner, "POST", policies(orgA), {
        name: "WhatsApp",
        firstResponseMinutes: 15,
        channels: ["whatsapp"],
        position: 1,
      }),
      201,
    );

    // Members read policies (the inbox shows them) but cannot change them.
    const listed = await json<{ policies: PolicyBody[] }>(
      call(staff, "GET", policies(orgA)),
      200,
    );
    expect(listed.policies.map((p) => p.name)).toEqual(["VIP", "WhatsApp"]);
    expect(
      (
        await call(staff, "POST", policies(orgA), {
          name: "Rogue",
          resolutionMinutes: 10,
        })
      ).status,
    ).toBe(403);

    // At least one target; names unique per workspace; labels must be ours.
    await json(call(owner, "POST", policies(orgA), { name: "Empty" }), 422);
    await json(
      call(owner, "POST", policies(orgA), {
        name: "VIP",
        resolutionMinutes: 10,
      }),
      409,
    );
    await json(
      call(owner, "POST", policies(orgA), {
        name: "Foreign label",
        resolutionMinutes: 10,
        labelIds: [labelB],
      }),
      422,
    );
    // A patch cannot leave a policy without targets.
    await json(
      call(owner, "PATCH", `${policies(orgA)}/${vip.policy.id}`, {
        firstResponseMinutes: null,
        nextResponseMinutes: null,
        resolutionMinutes: null,
      }),
      422,
    );
    const patched = await json<{ policy: PolicyBody }>(
      call(owner, "PATCH", `${policies(orgA)}/${vip.policy.id}`, {
        priorities: ["urgent", "high"],
      }),
      200,
    );
    expect(patched.policy.priorities).toEqual(["urgent", "high"]);
    await json(
      call(owner, "PATCH", `${policies(orgA)}/${vip.policy.id}`, {
        priorities: [],
      }),
      200,
    );
    // An update cannot add another workspace's label either...
    await json(
      call(owner, "PATCH", `${policies(orgA)}/${vip.policy.id}`, {
        labelIds: [vipLabel, labelB],
      }),
      422,
    );
    // ...but a label deleted since does not block saving the policy.
    const [temp] = await db
      .insert(label)
      .values({ workspaceId: orgA, name: `Temp ${RUN_ID}` })
      .returning();
    const withTemp = await json<{ policy: PolicyBody }>(
      call(owner, "POST", policies(orgA), {
        name: "Temp label",
        enabled: false,
        resolutionMinutes: 10,
        labelIds: [temp!.id],
      }),
      201,
    );
    await db.delete(label).where(eq(label.id, temp!.id));
    const resaved = await json<{ policy: PolicyBody }>(
      call(owner, "PATCH", `${policies(orgA)}/${withTemp.policy.id}`, {
        name: "Temp label (renamed)",
        labelIds: [temp!.id],
      }),
      200,
    );
    expect(resaved.policy.labelIds).toEqual([temp!.id]);
    await json(
      call(owner, "DELETE", `${policies(orgA)}/${withTemp.policy.id}`),
      200,
    );
  });

  it("keeps policies inside their workspace", async () => {
    const own = await json<{ policy: PolicyBody }>(
      call(ownerB, "POST", policies(orgB), {
        name: "B policy",
        resolutionMinutes: 60,
        labelIds: [labelB],
      }),
      201,
    );
    expect((await call(ownerB, "GET", policies(orgA))).status).toBe(403);
    expect(
      (
        await call(ownerB, "POST", policies(orgA), {
          name: "Intruder",
          resolutionMinutes: 5,
        })
      ).status,
    ).toBe(403);
    // A's owner addressing B's policy through A: not found, B unchanged.
    await json(
      call(owner, "PATCH", `${policies(orgA)}/${own.policy.id}`, {
        name: "Hijacked",
      }),
      404,
    );
    await json(
      call(owner, "DELETE", `${policies(orgA)}/${own.policy.id}`),
      404,
    );
    const [row] = await db
      .select({ name: slaPolicy.name })
      .from(slaPolicy)
      .where(eq(slaPolicy.id, own.policy.id));
    expect(row?.name).toBe("B policy");
    const listed = await json<{ policies: PolicyBody[] }>(
      call(owner, "GET", policies(orgA)),
      200,
    );
    expect(listed.policies.map((p) => p.name)).not.toContain("B policy");
  });

  it("a handoff starts a cycle under the first matching policy; leaving the queue ends it", async () => {
    const vipConv = await seedConversation(orgA);
    await db.insert(conversationLabel).values({
      conversationId: vipConv.id,
      labelId: vipLabel,
      workspaceId: orgA,
    });
    const waConv = await seedConversation(orgA, { channel: "whatsapp" });
    const plain = await seedConversation(orgA);
    const bConv = await seedConversation(orgB);
    await db.insert(conversationLabel).values({
      conversationId: bConv.id,
      labelId: labelB,
      workspaceId: orgB,
    });

    for (const c of [vipConv, waConv, plain]) await escalate(orgA, c.id);
    await escalate(orgB, bConv.id);

    const [vipCycle] = await cyclesOf(vipConv.id);
    expect(vipCycle).toMatchObject({
      workspaceId: orgA,
      policyName: "VIP",
      firstResponseMinutes: 60,
      nextResponseMinutes: 30,
      resolutionMinutes: 480,
      businessHoursOnly: true,
      endedAt: null,
    });
    expect((await cyclesOf(waConv.id))[0]?.policyName).toBe("WhatsApp");
    // No rule matches a plain widget conversation.
    expect(await cyclesOf(plain.id)).toEqual([]);
    // B's own policy, never A's.
    expect((await cyclesOf(bConv.id))[0]).toMatchObject({
      workspaceId: orgB,
      policyName: "B policy",
    });

    // Takeover keeps the same cycle; resolving ends it.
    await transitionConversation({
      workspaceId: orgA,
      conversationId: vipConv.id,
      event: "takeover",
      actor: { type: "user", id: staff.id },
    });
    expect(await cyclesOf(vipConv.id)).toHaveLength(1);
    await transitionConversation({
      workspaceId: orgA,
      conversationId: vipConv.id,
      event: "close",
      actor: { type: "user", id: staff.id },
    });
    const [ended] = await cyclesOf(vipConv.id);
    expect(ended?.endedAt).toBeInstanceOf(Date);

    // Handing back to the AI also ends the cycle.
    await transitionConversation({
      workspaceId: orgA,
      conversationId: waConv.id,
      event: "resume_ai",
      actor: { type: "user", id: staff.id },
    });
    expect((await cyclesOf(waConv.id))[0]?.endedAt).toBeInstanceOf(Date);
  });

  it("the inbox shows the time left on the most urgent target", async () => {
    const conv = await seedConversation(orgA, { channel: "whatsapp" });
    await escalate(orgA, conv.id);

    const list = await json<{
      conversations: { id: string; sla: SlaView | null }[];
    }>(call(staff, "GET", `${inbox(orgA)}/conversations?status=open`), 200);
    const row = list.conversations.find((c) => c.id === conv.id);
    // The agent has no business hours: 15 minutes around the clock.
    expect(row?.sla).toMatchObject({
      policyName: "WhatsApp",
      current: { target: "first_response", state: "running", paused: false },
    });
    expect(row?.sla?.current?.remainingMs).toBeGreaterThan(14 * MIN);
    expect(row?.sla?.current?.remainingMs).toBeLessThanOrEqual(15 * MIN);

    const detail = await json<{ conversation: { sla: SlaView | null } }>(
      call(staff, "GET", `${inbox(orgA)}/conversations/${conv.id}`),
      200,
    );
    expect(detail.conversation.sla?.policyName).toBe("WhatsApp");

    // A conversation no policy covers has no SLA.
    const plain = list.conversations.find((c) => c.sla === null);
    expect(plain).toBeDefined();
  });

  it("time left counts business hours only (fake clock)", async () => {
    const conv = await seedConversation(orgA, {
      agentId: agentHoursA,
      status: "waiting",
    });
    const [cycle] = await db
      .insert(conversationSla)
      .values({
        workspaceId: orgA,
        conversationId: conv.id,
        policyName: "Hours",
        firstResponseMinutes: 60,
        nextResponseMinutes: 30,
        resolutionMinutes: null,
        businessHoursOnly: true,
        startedAt: ksa("2025-01-15T16:30:00"),
      })
      .returning();
    const summary = { id: conv.id };

    // Wednesday 16:40 Riyadh: 20 minutes to close, 30 on Thursday.
    const [open] = await attachSla(orgA, [summary], ksa("2025-01-15T16:40:00"));
    expect(open?.sla?.current).toMatchObject({
      target: "first_response",
      remainingMs: 50 * MIN,
      paused: false,
    });
    // Friday (weekend): paused, the business time left unchanged.
    const [weekend] = await attachSla(
      orgA,
      [summary],
      ksa("2025-01-17T12:00:00"),
    );
    expect(weekend?.sla?.current).toMatchObject({
      state: "breached",
      paused: true,
    });

    // After the first staff reply, a visitor message starts a next-response
    // wait: due 30 business minutes later.
    await db.insert(message).values([
      {
        conversationId: conv.id,
        senderType: "human",
        content: "Hello",
        createdAt: ksa("2025-01-16T09:10:00"),
      },
      {
        conversationId: conv.id,
        senderType: "visitor",
        content: "Any news?",
        createdAt: ksa("2025-01-16T16:50:00"),
      },
    ]);
    const [waiting] = await attachSla(
      orgA,
      [summary],
      ksa("2025-01-16T16:55:00"),
    );
    expect(waiting?.sla?.current).toMatchObject({
      target: "next_response",
      dueAt: ksa("2025-01-19T09:20:00"),
      remainingMs: 25 * MIN,
    });
    await db.delete(conversationSla).where(eq(conversationSla.id, cycle!.id));
  });

  it("near-breach and breach alerts fire once; outcomes are recorded and settled (fake clock)", async () => {
    const conv = await seedConversation(orgA, {
      agentId: agentHoursA,
      status: "waiting",
    });
    const [cycle] = await db
      .insert(conversationSla)
      .values({
        workspaceId: orgA,
        conversationId: conv.id,
        policyName: "Hours",
        firstResponseMinutes: 60,
        nextResponseMinutes: null,
        resolutionMinutes: 8 * 60,
        businessHoursOnly: true,
        startedAt: ksa("2025-01-15T16:30:00"),
      })
      .returning();
    const sweep = (local: string) =>
      sweepSla({ workspaceId: orgA, now: ksa(local), recheckMs: 0 });

    // Wednesday evening: nothing due (20 of 60 business minutes used).
    await sweep("2025-01-15T22:00:00");
    expect(await eventsOf(cycle!.id)).toEqual([]);

    // Thursday 09:20 (50 of 60 minutes): near breach, once, even when two
    // sweeps race.
    await Promise.all([
      sweep("2025-01-16T09:20:00"),
      sweep("2025-01-16T09:20:00"),
    ]);
    await sweep("2025-01-16T09:21:00");
    expect(await eventsOf(cycle!.id)).toEqual([
      {
        target: "first_response",
        kind: "near_breach",
        targetStartedAt: ksa("2025-01-15T16:30:00"),
      },
    ]);
    expect(await slaNotifications(conv.id)).toEqual([
      { title: "SLA at risk", body: "Hours" },
    ]);

    // Thursday 09:30: breached, once.
    await sweep("2025-01-16T09:30:00");
    await sweep("2025-01-16T09:45:00");
    expect((await eventsOf(cycle!.id)).map((e) => e.kind)).toEqual([
      "near_breach",
      "breached",
    ]);
    expect((await slaNotifications(conv.id)).map((n) => n.title)).toEqual([
      "SLA at risk",
      "SLA breached",
    ]);

    // A late reply does not turn the miss into a met. Resolved by 11:00:
    // resolution met (2.5 of 8 business hours), and the cycle settles.
    await db.insert(message).values({
      conversationId: conv.id,
      senderType: "human",
      content: "Sorry for the wait",
      createdAt: ksa("2025-01-16T09:50:00"),
    });
    await db
      .update(conversationSla)
      .set({ endedAt: ksa("2025-01-16T11:00:00") })
      .where(eq(conversationSla.id, cycle!.id));
    await sweep("2025-01-16T11:01:00");
    const events = await eventsOf(cycle!.id);
    expect(events.map((e) => `${e.target}:${e.kind}`).sort()).toEqual([
      "first_response:breached",
      "first_response:near_breach",
      "resolution:met",
    ]);
    const [settled] = await cyclesOf(conv.id);
    expect(settled?.settledAt).toEqual(ksa("2025-01-16T11:01:00"));
    // No new alert for outcomes.
    expect(await slaNotifications(conv.id)).toHaveLength(2);
    await sweep("2025-01-16T12:00:00");
    expect(await eventsOf(cycle!.id)).toHaveLength(3);
  });

  it("applies a policy to a conversation already in the queue; sweeps stay in their workspace", async () => {
    // Queue conversations that match no policy come first in the scan order;
    // they never crowd a match out of a batch of one.
    for (const n of [1, 2]) {
      await seedConversation(orgA, {
        id: `0000${n}${RUN_ID}`,
        status: "waiting",
      });
    }
    const waiting = await seedConversation(orgA, {
      id: `0001${RUN_ID}`,
      status: "waiting",
      priority: "urgent",
    });
    const bWaiting = await seedConversation(orgB, { status: "waiting" });
    await db.insert(conversationLabel).values({
      conversationId: bWaiting.id,
      labelId: labelB,
      workspaceId: orgB,
    });
    await json(
      call(owner, "POST", policies(orgA), {
        name: "Urgent",
        firstResponseMinutes: 10,
        priorities: ["urgent"],
        businessHoursOnly: false,
        position: 5,
      }),
      201,
    );
    const now = new Date();
    await sweepSla({ workspaceId: orgA, now, recheckMs: 0, batchSize: 1 });
    expect((await cyclesOf(waiting.id))[0]).toMatchObject({
      policyName: "Urgent",
      startedAt: now,
    });
    // B's conversation matches B's policy but was not swept.
    expect(await cyclesOf(bWaiting.id)).toEqual([]);

    // A child ticket (#518) is internal work no one answers the customer on:
    // it matches the policy but never gets a cycle (no breach to alert).
    const child = await seedConversation(orgA, {
      status: "waiting",
      priority: "urgent",
      parentConversationId: waiting.id,
    });
    await sweepSla({ workspaceId: orgA, now, recheckMs: 0 });
    expect(await cyclesOf(child.id)).toEqual([]);
    await db.transaction((tx) =>
      startSlaCycle(tx, { workspaceId: orgA, conversationId: child.id }),
    );
    expect(await cyclesOf(child.id)).toEqual([]);
  });

  it("reports count SLA met and missed in the period", async () => {
    const report = await json<{
      sla: Record<
        "firstResponse" | "nextResponse" | "resolution",
        { met: number; missed: number }
      >;
    }>(call(staff, "GET", `/api/organizations/${orgA}/overview?days=7`), 200);
    expect(report.sla.firstResponse.missed).toBeGreaterThanOrEqual(1);
    expect(report.sla.resolution.met).toBeGreaterThanOrEqual(1);
    expect(report.sla.nextResponse).toEqual({ met: 0, missed: 0 });

    // Filtered to an agent without SLA outcomes: zeros.
    const filtered = await json<{
      sla: Record<string, { met: number; missed: number }>;
    }>(
      call(
        staff,
        "GET",
        `/api/organizations/${orgA}/overview?days=7&agentId=${agentA}`,
      ),
      200,
    );
    expect(filtered.sla.firstResponse).toEqual({ met: 0, missed: 0 });

    // B sees none of A's outcomes.
    const b = await json<{
      sla: Record<string, { met: number; missed: number }>;
    }>(call(ownerB, "GET", `/api/organizations/${orgB}/overview?days=7`), 200);
    expect(b.sla.firstResponse).toEqual({ met: 0, missed: 0 });
  });

  it("a conversation that left the queue another way ends its cycle without alerts", async () => {
    const conv = await seedConversation(orgA, { priority: "urgent" });
    await escalate(orgA, conv.id);
    const [cycle] = await cyclesOf(conv.id);
    expect(cycle).toMatchObject({ policyName: "Urgent", endedAt: null });
    // Overdue, then closed behind the state machine's back.
    await db
      .update(conversationSla)
      .set({ startedAt: new Date(Date.now() - 2 * 60 * MIN) })
      .where(eq(conversationSla.id, cycle!.id));
    await db
      .update(conversation)
      .set({ status: "closed", handlingMode: "ai" })
      .where(eq(conversation.id, conv.id));

    const now = new Date();
    await sweepSla({ workspaceId: orgA, now, recheckMs: 0 });

    expect(
      (await slaNotifications(conv.id)).filter((n) =>
        n.title.startsWith("SLA"),
      ),
    ).toEqual([]);
    const [ended] = await cyclesOf(conv.id);
    expect(ended).toMatchObject({ endedAt: now, settledAt: now });
    // The miss still counts in the reports.
    expect(
      (await eventsOf(cycle!.id)).map((e) => `${e.target}:${e.kind}`),
    ).toContain("first_response:breached");
  });

  it("deleting a policy keeps running cycles and their name", async () => {
    const [vip] = await db
      .select({ id: slaPolicy.id })
      .from(slaPolicy)
      .where(and(eq(slaPolicy.workspaceId, orgA), eq(slaPolicy.name, "VIP")));
    const conv = await seedConversation(orgA);
    await db.insert(conversationLabel).values({
      conversationId: conv.id,
      labelId: vipLabel,
      workspaceId: orgA,
    });
    await escalate(orgA, conv.id);
    await json(call(admin, "DELETE", `${policies(orgA)}/${vip!.id}`), 200);
    const [cycle] = await cyclesOf(conv.id);
    expect(cycle).toMatchObject({ policyId: null, policyName: "VIP" });
  });

  it("a late match on a conversation staff already answered tracks no first response (fake clock)", async () => {
    const [tagged] = await db
      .insert(label)
      .values({ workspaceId: orgA, name: `Answered ${RUN_ID}` })
      .returning();
    await json(
      call(owner, "POST", policies(orgA), {
        name: "Answered",
        firstResponseMinutes: 10,
        nextResponseMinutes: 20,
        resolutionMinutes: 480,
        businessHoursOnly: false,
        labelIds: [tagged!.id],
        position: 10,
      }),
      201,
    );
    const tag = (conversationId: string) =>
      db.insert(conversationLabel).values({
        conversationId,
        labelId: tagged!.id,
        workspaceId: orgA,
      });

    // Taken over and answered; now waiting on the customer.
    const t0 = new Date();
    const answered = await seedConversation(orgA, { status: "human_handling" });
    await db.insert(message).values([
      {
        conversationId: answered.id,
        senderType: "visitor",
        content: "Help please",
        createdAt: new Date(t0.getTime() - 40 * MIN),
      },
      {
        conversationId: answered.id,
        senderType: "human",
        content: "Done, anything else?",
        createdAt: new Date(t0.getTime() - 30 * MIN),
      },
    ]);
    // Answered in an earlier stay only: handed back to the AI, then handed
    // off again. This stay has no staff reply yet.
    const again = await seedConversation(orgA);
    await escalate(orgA, again.id);
    await transitionConversation({
      workspaceId: orgA,
      conversationId: again.id,
      event: "takeover",
      actor: { type: "user", id: staff.id },
    });
    await db.insert(message).values({
      conversationId: again.id,
      senderType: "human",
      content: "Earlier answer",
    });
    await transitionConversation({
      workspaceId: orgA,
      conversationId: again.id,
      event: "resume_ai",
      actor: { type: "user", id: staff.id },
    });
    await escalate(orgA, again.id);

    // Labelled later: the next sweep applies the policy to both.
    await tag(answered.id);
    await tag(again.id);
    const now = new Date();
    const at = (minutes: number) => new Date(now.getTime() + minutes * MIN);
    const sweep = (when: Date) =>
      sweepSla({ workspaceId: orgA, now: when, recheckMs: 0 });
    await sweep(now);
    const [cycle] = await cyclesOf(answered.id);
    expect(cycle).toMatchObject({
      policyName: "Answered",
      startedAt: now,
      answeredAt: new Date(t0.getTime() - 30 * MIN),
      endedAt: null,
    });
    const [againCycle] = await cyclesOf(again.id);
    expect(againCycle).toMatchObject({
      policyName: "Answered",
      answeredAt: null,
      endedAt: null,
    });

    // The inbox does not ask the answered conversation for a first response.
    const [view, againView] = await attachSla(
      orgA,
      [{ id: answered.id }, { id: again.id }],
      at(5),
    );
    expect(view?.sla?.current?.target).toBe("resolution");
    expect(againView?.sla?.current?.target).toBe("first_response");

    // Two hours on, no reply: no first-response miss and no alert for the
    // answered conversation; the one answered only in an earlier stay misses.
    await sweep(at(120));
    expect(await eventsOf(cycle!.id)).toEqual([]);
    expect(await slaNotifications(answered.id)).toEqual([]);
    expect(
      (await eventsOf(againCycle!.id)).map((e) => `${e.target}:${e.kind}`),
    ).toEqual(["first_response:breached"]);

    // A new customer message starts a next-response wait (20 minutes).
    await db.insert(message).values({
      conversationId: answered.id,
      senderType: "visitor",
      content: "One more thing",
      createdAt: at(180),
    });
    await sweep(at(210));
    expect(await eventsOf(cycle!.id)).toEqual([
      {
        target: "next_response",
        kind: "breached",
        targetStartedAt: at(180),
      },
    ]);
    expect(await slaNotifications(answered.id)).toEqual([
      { title: "SLA breached", body: "Answered" },
    ]);
  });
});
