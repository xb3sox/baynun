/**
 * Issue #89: workspace Home overview. Real HTTP calls through `appRouter`
 * for auth, membership and tenant scoping; the service is called directly
 * with a fixed clock for the UTC period boundaries.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  agentWidgetEmbed,
  appointmentRequest,
  auditEvent,
  channelConnection,
  conversation,
  dataSource,
  lead,
  message,
  organization,
  unresolvedInquiry,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { transitionConversation } from "../modules/escalation/handoff";
import {
  getWorkspaceOverview,
  periodWindow,
} from "../modules/overview/service";
import { updateConversationRetentionDays } from "../modules/privacy/retention";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `overview-${label}-${RUN_ID}@example.com`;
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

async function call(actor: Actor, path: string) {
  return appRouter.request(`${ORIGIN}${path}`, {
    headers: { cookie: actor.cookie, origin: ORIGIN },
  });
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

const overview = (orgId: string, days?: number) =>
  `/api/organizations/${orgId}/overview${days ? `?days=${days}` : ""}`;

const services = (group: { items: { service: string | null }[] }) =>
  group.items.map((item) => item.service);

let owner: Actor;
let staff: Actor;
let outsider: Actor;
let orgA: string;
let orgB: string;

/** Whether Home shows the change from the period before. */
async function isCompared(workspaceId: string, days: 30 | 90, now: Date) {
  const overview = await getWorkspaceOverview(workspaceId, days, now);
  return overview.previousTotals !== null;
}

describe("Issue #89: workspace overview", () => {
  beforeAll(async () => {
    [owner, staff, outsider] = await Promise.all([
      signIn("owner"),
      signIn("staff"),
      signIn("outsider"),
    ]);
    orgA = await createOrg(owner, `overview-a-${RUN_ID}`);
    orgB = await createOrg(outsider, `overview-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: staff.id, organizationId: orgA, role: "member" },
    });
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("returns an honest empty overview for a new workspace", async () => {
    const res = await call(staff, overview(orgA));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      period: { days: number; timeZone: string };
      setup: Record<string, unknown>;
      series: { date: string; conversations: number }[];
      totals: Record<string, number>;
      previousTotals: Record<string, number>;
      channels: unknown[];
      csat: { up: number; down: number };
      aiReplyQuota: { used: number; limit: number };
      attention: Record<string, { count: number; items: unknown[] }>;
    };
    expect(body.period).toMatchObject({ days: 7, timeZone: "UTC" });
    expect(body.setup).toEqual({
      agentCount: 0,
      agent: null,
      knowledge: { ready: 0, processing: 0 },
      previewed: false,
      published: false,
      widgetSeenAt: null,
      widgetOrigin: null,
      firstConversationAt: null,
      whatsappConnected: false,
    });
    expect(body.series).toHaveLength(7);
    expect(body.series.every((d) => d.conversations === 0)).toBe(true);
    expect(body.totals).toEqual({
      conversations: 0,
      handedOff: 0,
      leads: 0,
      appointments: 0,
      aiReplies: 0,
      unanswered: 0,
      aiModelReplies: 0,
      aiCostUsd: 0,
      aiCredits: 0,
    });
    expect(body.aiReplyQuota.used).toBe(0);
    expect(body.aiReplyQuota.limit).toBeGreaterThan(0);
    for (const group of Object.values(body.attention)) {
      expect(group).toEqual({ count: 0, items: [] });
    }
    expect(body.previousTotals).toEqual(body.totals);
    expect(body.channels).toEqual([]);
    expect(body.csat).toEqual({ up: 0, down: 0 });
    expect((await call(staff, overview(orgA, 30))).status).toBe(200);
    const quarter = await call(staff, overview(orgA, 90));
    expect(quarter.status).toBe(200);
    expect(
      ((await quarter.json()) as { series: unknown[] }).series,
    ).toHaveLength(90);
    expect((await call(staff, overview(orgA, 14))).status).toBe(422);
  }, 30_000);

  it("is member-only and never mixes workspaces", async () => {
    expect((await call(outsider, overview(orgA))).status).toBe(403);
    const [agentA] = await db
      .insert(agent)
      .values({ workspaceId: orgA, name: "A", slug: `ov-a-${RUN_ID}` })
      .returning();
    const [convA] = await db
      .insert(conversation)
      .values({
        workspaceId: orgA,
        agentId: agentA!.id,
        visitorId: "v-iso",
        channel: "whatsapp",
        status: "waiting",
        handlingMode: "human",
        csatRating: "up",
        csatAt: new Date(),
      })
      .returning();
    // Org A traffic in the previous window too (10 days ago).
    await db.insert(conversation).values({
      workspaceId: orgA,
      agentId: agentA!.id,
      visitorId: "v-iso-old",
      channel: "widget",
      createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    });
    await db.insert(message).values([
      { conversationId: convA!.id, senderType: "agent", content: "a" },
      {
        conversationId: convA!.id,
        senderType: "human",
        content: "b",
        deliveryStatus: "failed",
      },
    ]);
    await db.insert(lead).values({
      workspaceId: orgA,
      agentId: agentA!.id,
      visitorId: "v-iso",
      phone: "+966500000009",
    });
    await db.insert(appointmentRequest).values([
      {
        workspaceId: orgA,
        agentId: agentA!.id,
        conversationId: convA!.id,
        requestedAt: new Date(),
      },
      {
        workspaceId: orgA,
        agentId: agentA!.id,
        conversationId: convA!.id,
        confirmedAt: new Date(),
        status: "confirmed",
      },
    ]);
    await db.insert(dataSource).values({
      workspaceId: orgA,
      agentId: agentA!.id,
      type: "text",
      name: "A only",
      contentHash: "iso",
      status: "failed",
    });
    await db.insert(unresolvedInquiry).values({
      workspaceId: orgA,
      agentId: agentA!.id,
      normalizedQuestion: "a only",
      sampleQuestion: "A only?",
    });
    const res = await call(outsider, overview(orgB));
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = (await res.json()) as {
      setup: { agentCount: number; widgetSeenAt: string | null };
      totals: Record<string, number>;
      previousTotals: Record<string, number>;
      channels: unknown[];
      csat: { up: number; down: number };
      aiReplyQuota: { used: number };
      attention: Record<string, { count: number }>;
    };
    expect(body.setup.agentCount).toBe(0);
    expect(Object.values(body.previousTotals).every((n) => n === 0)).toBe(true);
    expect(body.channels).toEqual([]);
    expect(body.csat).toEqual({ up: 0, down: 0 });
    expect(body.setup.widgetSeenAt).toBeNull();
    expect(Object.values(body.totals).every((n) => n === 0)).toBe(true);
    expect(body.aiReplyQuota.used).toBe(0);
    expect(Object.values(body.attention).map((g) => g.count)).toEqual([
      0, 0, 0, 0, 0, 0, 0,
    ]);
    // Org A's own overview does see them.
    const own = (await (await call(staff, overview(orgA))).json()) as {
      totals: Record<string, number>;
      previousTotals: Record<string, number>;
      channels: { channel: string; conversations: number }[];
      csat: { up: number; down: number };
      attention: Record<string, { count: number }>;
    };
    expect(own.totals).toMatchObject({ leads: 1, appointments: 2 });
    expect(own.previousTotals).toMatchObject({ conversations: 1 });
    expect(own.channels).toEqual([{ channel: "whatsapp", conversations: 1 }]);
    expect(own.csat).toEqual({ up: 1, down: 0 });
    expect(Object.values(own.attention).map((g) => g.count)).toEqual([
      1, 1, 1, 1, 1, 1, 1,
    ]);
  }, 30_000);

  it("lists a request for any day until the team answers it", async () => {
    const workspaceId = await createOrg(owner, `overview-req-${RUN_ID}`);
    const now = new Date();
    const inDays = (days: number) =>
      new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    const [bot] = await db
      .insert(agent)
      .values({ workspaceId, name: "Req", slug: `ov-req-${RUN_ID}` })
      .returning();
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId,
        agentId: bot!.id,
        visitorId: "v-req",
        channel: "widget",
      })
      .returning();
    const request = async (
      service: string,
      values: Partial<typeof appointmentRequest.$inferInsert>,
    ) => {
      const [row] = await db
        .insert(appointmentRequest)
        .values({
          workspaceId,
          agentId: bot!.id,
          conversationId: conv!.id,
          service,
          ...values,
        })
        .returning();
      return row!.id;
    };
    const nextWeek = await request("Next week", { requestedAt: inDays(7) });
    const moved = await request("Tomorrow", { requestedAt: inDays(1) });
    const declined = await request("No time", {
      requestedTimeText: "any evening",
    });
    await request("Last week", { requestedAt: inDays(-7) });
    await request("Yesterday", {
      requestedAt: inDays(-1),
      // A zone the row cannot use falls back to the workspace's.
      timezone: "Not/AZone",
    });
    await request("Two weeks ago", { requestedAt: inDays(-14) });
    await request("Confirmed today", { status: "confirmed", confirmedAt: now });

    const attention = async () =>
      (await getWorkspaceOverview(workspaceId, 7, now)).attention;

    // Times still ahead first, soonest first; then no time; then the times
    // that passed unanswered, latest first. Five of the six are listed.
    const before = await attention();
    expect(before.appointmentRequests.count).toBe(6);
    expect(services(before.appointmentRequests)).toEqual([
      "Tomorrow",
      "Next week",
      "No time",
      "Yesterday",
      "Last week",
    ]);
    expect(before.appointmentRequests.items[2]).toMatchObject({
      startsAt: null,
      requestedTimeText: "any evening",
    });
    expect(before.appointmentRequests.items[3]?.timezone).toBe("Asia/Riyadh");
    expect(services(before.todayAppointments)).toEqual(["Confirmed today"]);

    // The team's own actions take each one off the list.
    const act = async (id: string, action: string, body: object) => {
      const res = await appRouter.request(
        `${ORIGIN}/api/organizations/${workspaceId}/appointments/${id}/${action}`,
        {
          method: "POST",
          headers: {
            cookie: owner.cookie,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        },
      );
      expect(res.status).toBe(200);
    };
    await act(nextWeek, "confirm", { time: inDays(7).toISOString() });
    // Moved, and nobody has told the customer yet: it still waits, at its
    // new time, as on the Appointments page.
    await act(moved, "reschedule", { time: inDays(3).toISOString() });
    await act(declined, "reject", {});
    const after = await attention();
    expect(after.appointmentRequests.count).toBe(4);
    expect(services(after.appointmentRequests)).toEqual([
      "Tomorrow",
      "Yesterday",
      "Last week",
      "Two weeks ago",
    ]);
    expect(after.appointmentRequests.items[0]?.startsAt).toEqual(inDays(3));
    expect(services(after.todayAppointments)).toEqual(["Confirmed today"]);

    // Moved to today: one list, not both.
    await act(moved, "reschedule", {
      time: new Date(now.getTime() + 60_000).toISOString(),
    });
    const today = await attention();
    expect(services(today.appointmentRequests)[0]).toBe("Tomorrow");
    expect(services(today.todayAppointments)).toEqual(["Confirmed today"]);
  }, 60_000);

  it("lists the customers who have waited longest, not the newest five", async () => {
    const workspaceId = await createOrg(owner, `overview-wait-${RUN_ID}`);
    const now = new Date();
    const [bot] = await db
      .insert(agent)
      .values({ workspaceId, name: "Wait", slug: `ov-wait-${RUN_ID}` })
      .returning();
    // Six customers, one more than Home lists; the first has waited longest.
    const rows = await db
      .insert(conversation)
      .values(
        [6, 5, 4, 3, 2, 1].map((hours) => ({
          workspaceId,
          agentId: bot!.id,
          visitorId: `v-wait-${hours}`,
          channel: "widget" as const,
          status: "waiting" as const,
          title: `${hours}h`,
          lastMessageAt: new Date(now.getTime() - hours * 60 * 60 * 1000),
        })),
      )
      .returning({ id: conversation.id });
    expect(rows).toHaveLength(6);

    const { attention } = await getWorkspaceOverview(workspaceId, 7, now);
    expect(attention.waiting.count).toBe(6);
    expect(attention.waiting.items.map((item) => item.title)).toEqual([
      "6h",
      "5h",
      "4h",
      "3h",
      "2h",
    ]);
  }, 60_000);

  it("names only the workspace's paused agents", async () => {
    const workspaceId = await createOrg(owner, `overview-paused-${RUN_ID}`);
    const elsewhere = await createOrg(owner, `overview-other-${RUN_ID}`);
    expect((await getWorkspaceOverview(workspaceId, 7)).pausedAgents).toEqual(
      [],
    );
    const values = (["draft", "active", "paused", "archived"] as const).map(
      (status) => ({
        workspaceId,
        name: status,
        slug: `ov-${status}-${RUN_ID}`,
        status,
      }),
    );
    const rows = await db
      .insert(agent)
      .values([
        ...values,
        {
          workspaceId: elsewhere,
          name: "Elsewhere",
          slug: `ov-elsewhere-${RUN_ID}`,
          status: "paused",
        },
      ])
      .returning({ id: agent.id, name: agent.name });
    const { pausedAgents } = await getWorkspaceOverview(workspaceId, 7);
    expect(pausedAgents).toEqual(rows.filter((row) => row.name === "paused"));
  }, 60_000);

  it("tells waiting guests apart by their own last words", async () => {
    const workspaceId = await createOrg(owner, `overview-words-${RUN_ID}`);
    const [bot] = await db
      .insert(agent)
      .values({ workspaceId, name: "Words", slug: `ov-words-${RUN_ID}` })
      .returning();
    const [chat] = await db
      .insert(conversation)
      .values({
        workspaceId,
        agentId: bot!.id,
        visitorId: "v-words",
        channel: "hosted",
        status: "waiting",
      })
      .returning();
    const long = `Do you open on Friday? ${"x".repeat(500)}`;
    await db.insert(message).values(
      (
        [
          ["visitor", "Hello"],
          ["visitor", long],
          ["agent", "The team will reply."],
          ["note", "A note for the team"],
        ] as const
      ).map(([senderType, content], minute) => ({
        conversationId: chat!.id,
        senderType,
        content,
        createdAt: new Date(Date.UTC(2027, 0, 1, 9, minute)),
      })),
    );
    const { attention } = await getWorkspaceOverview(workspaceId, 7);
    expect(attention.waiting.items[0]?.lastCustomerMessage).toBe(
      long.slice(0, 200),
    );
  }, 60_000);

  it("compares with an earlier period only while its chats are kept (#1177)", async () => {
    const workspaceId = await createOrg(owner, `overview-r-${RUN_ID}`);
    const now = new Date("2030-06-15T12:00:00.000Z");
    const comparable = async (days: 7 | 30 | 90) =>
      (await getWorkspaceOverview(workspaceId, days, now)).previousTotals !==
      null;

    // New workspaces keep chats 90 days: the 90 days before are deleted.
    expect(await comparable(90)).toBe(false);
    expect(await comparable(30)).toBe(true);
    expect(await comparable(7)).toBe(true);

    // 180 days reach the first day of the earlier period; null keeps all.
    for (const conversationRetentionDays of [180, 365, null]) {
      await db
        .update(organization)
        .set({ conversationRetentionDays })
        .where(eq(organization.id, workspaceId));
      expect(await comparable(90)).toBe(true);
    }
  }, 60_000);

  it("hides an earlier period deleted before retention was raised (#1221)", async () => {
    const other = await createOrg(owner, `overview-rb-${RUN_ID}`);
    const raisedAt = new Date();
    const daysLater = (days: number) =>
      new Date(raisedAt.getTime() + days * 24 * 60 * 60_000);

    for (const [index, raised] of ([180, 365, null] as const).entries()) {
      const workspaceId = await createOrg(
        owner,
        `overview-r${index}-${RUN_ID}`,
      );
      await updateConversationRetentionDays({
        workspaceId,
        actorId: owner.id,
        retentionDays: raised,
      });
      expect(await isCompared(workspaceId, 90, raisedAt)).toBe(false);
      expect(await isCompared(workspaceId, 30, raisedAt)).toBe(true);
      // Until every day of the earlier period was kept under the new setting.
      expect(await isCompared(workspaceId, 90, daysLater(80))).toBe(false);
      expect(await isCompared(workspaceId, 90, daysLater(100))).toBe(true);
    }

    // Another workspace that always kept its chats still compares.
    await db
      .update(organization)
      .set({ conversationRetentionDays: null })
      .where(eq(organization.id, other));
    expect(await isCompared(other, 90, raisedAt)).toBe(true);
  }, 60_000);

  it("keeps comparing after the first limit on chats that were all kept (#1221)", async () => {
    const workspaceId = await createOrg(owner, `overview-rk-${RUN_ID}`);
    await db
      .update(organization)
      .set({ conversationRetentionDays: null })
      .where(eq(organization.id, workspaceId));
    await updateConversationRetentionDays({
      workspaceId,
      actorId: owner.id,
      retentionDays: 365,
    });
    const overview = await getWorkspaceOverview(workspaceId, 90, new Date());
    expect(overview.previousTotals).not.toBeNull();
  }, 60_000);

  it("counts each number from its table within whole UTC days", async () => {
    const workspaceId = await createOrg(owner, `overview-c-${RUN_ID}`);
    const now = new Date("2030-06-15T12:00:00.000Z");
    const { from, keys, previousFrom } = periodWindow(7, now);
    expect(from.toISOString()).toBe("2030-06-09T00:00:00.000Z");
    expect(previousFrom.toISOString()).toBe("2030-06-02T00:00:00.000Z");
    expect(keys[0]).toBe("2030-06-09");
    expect(keys.at(-1)).toBe("2030-06-15");

    const [bot] = await db
      .insert(agent)
      .values({
        workspaceId,
        name: "Bot",
        slug: `ov-c-${RUN_ID}`,
        currentReleaseId: "release-x",
        status: "active",
      })
      .returning();
    const agentId = bot!.id;
    const seed = (values: Partial<typeof conversation.$inferInsert>) =>
      db
        .insert(conversation)
        .values({
          workspaceId,
          agentId,
          visitorId: `v-${crypto.randomUUID().slice(0, 6)}`,
          channel: "widget",
          ...values,
        })
        .returning()
        .then((rows) => rows[0]!);

    // First instant of the period: in. One millisecond before: only in 30d
    // and in the previous 7 days, whose first instant is in and the
    // millisecond before it out.
    const first = await seed({
      createdAt: from,
      // Rated after the period ends: not this period's CSAT.
      csatRating: "up",
      csatAt: new Date("2030-06-16T00:00:00.000Z"),
    });
    const before = await seed({
      createdAt: new Date(from.getTime() - 1),
      // Started before the period, rated in it: CSAT counts by rating time.
      csatRating: "down",
      csatAt: from,
    });
    await seed({ createdAt: previousFrom, channel: "hosted" });
    await seed({ createdAt: new Date(previousFrom.getTime() - 1) });
    const today = await seed({
      createdAt: new Date("2030-06-15T08:00:00.000Z"),
      channel: "whatsapp",
      csatRating: "up",
      csatAt: new Date("2030-06-15T09:00:00.000Z"),
    });
    // Two channels on the same UTC day: one day total, split by channel.
    await seed({ createdAt: new Date("2030-06-15T10:00:00.000Z") });
    // A previous-period conversation handed off during this period: counts
    // for the window it started in only once that window includes the
    // handoff, so it never rewrites the previous period's delta base.
    await db.insert(auditEvent).values({
      workspaceId,
      sequenceNumber: 999,
      actorType: "system",
      action: "conversation.escalate",
      resourceType: "conversation",
      resourceId: before.id,
      createdAt: new Date(from.getTime() + 60 * 60 * 1000),
    });
    // From the end of the last day on: outside the period.
    await seed({ createdAt: new Date("2030-06-16T00:00:00.000Z") });
    // Playground threads are internal tests: never counted, never "waiting".
    await seed({ createdAt: from, channel: "playground", status: "waiting" });

    await transitionConversation({
      workspaceId,
      conversationId: first.id,
      event: "escalate",
      actor: { type: "system" },
    });
    await db.insert(message).values([
      {
        conversationId: today.id,
        senderType: "agent",
        content: "answer",
        // A larger model's reply: its credits and cost (issue #102).
        metadata: {
          model: "gpt-4o",
          creditMultiplier: 17,
          estimatedCostUsd: 0.0002,
        },
        createdAt: new Date("2030-06-15T08:01:00.000Z"),
      },
      {
        conversationId: today.id,
        senderType: "agent",
        content: "I don't know",
        isRefusal: true,
        createdAt: new Date("2030-06-15T08:02:00.000Z"),
      },
      {
        // A stored quota notice is not an AI reply.
        conversationId: today.id,
        senderType: "agent",
        content: "Quota notice",
        metadata: { quotaExceeded: true },
        createdAt: new Date("2030-06-15T08:02:30.000Z"),
      },
      {
        conversationId: today.id,
        senderType: "human",
        content: "failed send",
        deliveryStatus: "failed",
        createdAt: new Date("2030-06-15T08:03:00.000Z"),
      },
    ]);
    await db.insert(lead).values([
      {
        workspaceId,
        agentId,
        visitorId: "l1",
        phone: "+966500000001",
        createdAt: from,
      },
      {
        workspaceId,
        agentId,
        visitorId: "l2",
        phone: "+966500000002",
        createdAt: new Date(from.getTime() - 1),
      },
    ]);
    await db.insert(appointmentRequest).values([
      {
        workspaceId,
        agentId,
        conversationId: today.id,
        createdAt: new Date("2030-06-14T10:00:00.000Z"),
        // Requested for tomorrow: not on today's list.
        requestedAt: new Date("2030-06-16T09:00:00.000Z"),
      },
      {
        workspaceId,
        agentId,
        conversationId: today.id,
        service: "Cleaning",
        createdAt: new Date("2030-06-01T10:00:00.000Z"),
        requestedAt: new Date("2030-06-15T16:00:00.000Z"),
        status: "confirmed",
      },
      {
        workspaceId,
        agentId,
        conversationId: today.id,
        createdAt: new Date("2030-06-01T10:00:00.000Z"),
        requestedAt: new Date("2030-06-15T15:00:00.000Z"),
        // Cancelled: nothing to prepare for.
        status: "cancelled",
      },
    ]);
    // A lead someone already contacted is not "new".
    await db.insert(lead).values({
      workspaceId,
      agentId,
      visitorId: "l3",
      name: "Contacted",
      phone: "+966500000003",
      status: "contacted",
      createdAt: new Date("2030-05-01T10:00:00.000Z"),
    });
    await db.insert(dataSource).values([
      {
        workspaceId,
        agentId,
        type: "url",
        name: "Site",
        contentHash: "h1",
        status: "ready",
      },
      { workspaceId, agentId, type: "text", name: "New", contentHash: "h3" },
      {
        workspaceId,
        agentId,
        type: "url",
        name: "Broken",
        contentHash: "h2",
        status: "failed",
      },
    ]);

    const week = await getWorkspaceOverview(workspaceId, 7, now);
    expect(week.totals).toEqual({
      conversations: 3,
      handedOff: 1,
      leads: 1,
      appointments: 1,
      aiReplies: 2,
      unanswered: 1,
      // Only model replies carry credits and cost: the gpt-4o reply's 17;
      // the refusal ran no model and counts none.
      aiModelReplies: 1,
      aiCostUsd: 0.0002,
      aiCredits: 17,
    });
    expect(week.series.find((d) => d.date === "2030-06-09")).toEqual({
      date: "2030-06-09",
      conversations: 1,
      handedOff: 1,
    });
    expect(week.series.find((d) => d.date === "2030-06-15")).toEqual({
      date: "2030-06-15",
      conversations: 2,
      handedOff: 0,
    });
    expect(week.previousTotals).toEqual({
      conversations: 2,
      handedOff: 0,
      leads: 1,
      appointments: 0,
      aiReplies: 0,
      unanswered: 0,
      aiModelReplies: 0,
      aiCostUsd: 0,
      aiCredits: 0,
    });
    expect(week.period.previousFrom).toEqual(previousFrom);
    expect(week.channels).toEqual([
      { channel: "widget", conversations: 2 },
      { channel: "whatsapp", conversations: 1 },
    ]);
    expect(week.csat).toEqual({ up: 1, down: 1 });
    expect(week.setup).toMatchObject({
      agentCount: 1,
      agent: { id: agentId, name: "Bot" },
      knowledge: { ready: 1, processing: 1 },
      previewed: true,
      published: true,
    });
    expect(week.setup.widgetSeenAt).not.toBeNull();
    expect(week.setup.whatsappConnected).toBe(false);
    expect(week.attention.waiting.items.map((c) => c.id)).toEqual([first.id]);
    expect(week.attention.failedWhatsApp).toMatchObject({
      count: 1,
      items: [{ conversationId: today.id }],
    });
    expect(week.attention.failedSources).toMatchObject({
      count: 1,
      items: [{ name: "Broken", agentId, agentName: "Bot" }],
    });
    // Home's "needs you" list (#291): leads nobody contacted yet, newest
    // first, and today's live appointments (in their own zone) by time.
    expect(week.attention.newLeads).toMatchObject({
      count: 2,
      items: [{ phone: "+966500000001" }, { phone: "+966500000002" }],
    });
    expect(week.attention.todayAppointments).toMatchObject({
      count: 1,
      items: [
        { service: "Cleaning", status: "confirmed", conversationId: today.id },
      ],
    });

    const month = await getWorkspaceOverview(workspaceId, 30, now);
    expect(month.series).toHaveLength(30);
    // The 30 days include the handoff of the conversation started before
    // the week, so it counts here.
    expect(month.totals).toMatchObject({
      conversations: 6,
      handedOff: 2,
      leads: 2,
    });
    expect(month.series.find((d) => d.date === "2030-06-08")).toEqual({
      date: "2030-06-08",
      conversations: 1,
      handedOff: 1,
    });
    expect(month.channels).toEqual([
      { channel: "widget", conversations: 4 },
      { channel: "hosted", conversations: 1 },
      { channel: "whatsapp", conversations: 1 },
    ]);
    expect(before.id).toBeTruthy();

    // WhatsApp counts once a real number of this agent is connected: a test
    // number or a pending connection does not.
    const phone = `ov-${RUN_ID}`;
    await db.insert(channelConnection).values([
      {
        workspaceId,
        agentId,
        phoneNumberId: `${phone}-sandbox`,
        status: "connected",
        sandbox: true,
      },
      {
        workspaceId,
        agentId,
        phoneNumberId: `${phone}-pending`,
        status: "pending",
      },
    ]);
    expect(
      (await getWorkspaceOverview(workspaceId, 7, now)).setup.whatsappConnected,
    ).toBe(false);
    // Connected without credentials: the webhook cannot accept it either.
    await db.insert(channelConnection).values({
      workspaceId,
      agentId,
      phoneNumberId: `${phone}-nocreds`,
      status: "connected",
    });
    expect(
      (await getWorkspaceOverview(workspaceId, 7, now)).setup.whatsappConnected,
    ).toBe(false);
    await db.insert(channelConnection).values({
      workspaceId,
      agentId,
      phoneNumberId: `${phone}-live`,
      status: "connected",
      accessTokenEncrypted: "envelope",
      appSecretEncrypted: "envelope",
    });
    expect(
      (await getWorkspaceOverview(workspaceId, 7, now)).setup.whatsappConnected,
    ).toBe(true);
  }, 30_000);

  it("tracks where the widget is installed and the first real conversation (#77)", async () => {
    const workspaceId = await createOrg(owner, `overview-d-${RUN_ID}`);
    const now = new Date("2030-06-15T12:00:00.000Z");
    const [bot, other] = await db
      .insert(agent)
      .values([
        {
          workspaceId,
          name: "Live",
          slug: `ov-d-${RUN_ID}`,
          currentReleaseId: "release-d",
          status: "active",
          createdAt: new Date("2030-06-01T00:00:00.000Z"),
        },
        {
          workspaceId,
          name: "Other",
          slug: `ov-d2-${RUN_ID}`,
          createdAt: new Date("2030-06-02T00:00:00.000Z"),
        },
      ])
      .returning();
    const setup = async () =>
      (await getWorkspaceOverview(workspaceId, 7, now)).setup;
    const talk = (
      agentId: string,
      channel: (typeof conversation.$inferInsert)["channel"],
      createdAt: Date,
    ) =>
      db.insert(conversation).values({
        workspaceId,
        agentId,
        visitorId: `v-${crypto.randomUUID().slice(0, 6)}`,
        channel,
        createdAt,
      });

    expect(await setup()).toMatchObject({
      agent: { id: bot!.id },
      widgetOrigin: null,
      firstConversationAt: null,
    });

    // Tests in the playground and another agent's traffic do not count.
    await talk(bot!.id, "playground", new Date("2030-06-03T00:00:00.000Z"));
    await talk(other!.id, "widget", new Date("2030-06-04T00:00:00.000Z"));
    await db
      .insert(agentWidgetEmbed)
      .values({ agentId: other!.id, origin: "https://other.example.sa" });
    expect(await setup()).toMatchObject({
      widgetOrigin: null,
      firstConversationAt: null,
      widgetSeenAt: null,
    });

    // The widget loaded on the business's site: installed, no visitor yet.
    await db
      .insert(agentWidgetEmbed)
      .values({ agentId: bot!.id, origin: "https://shop.example.sa" });
    expect(await setup()).toMatchObject({
      widgetOrigin: "https://shop.example.sa",
      firstConversationAt: null,
    });

    // The first real conversation is the earliest one on any real channel.
    await talk(bot!.id, "whatsapp", new Date("2030-06-10T00:00:00.000Z"));
    await talk(bot!.id, "hosted", new Date("2030-06-06T00:00:00.000Z"));
    expect((await setup()).firstConversationAt).toEqual(
      new Date("2030-06-06T00:00:00.000Z"),
    );
  }, 30_000);
});
