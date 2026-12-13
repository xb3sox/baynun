/**
 * Issue #519: per staff member and per team reports (conversations handled,
 * first-response time, resolution time, CSAT) for a date range in the
 * workspace's time zone, and their CSV export. A seeded fixture with fixed
 * times checks every number; real HTTP calls through `appRouter` check
 * auth, membership and tenant scoping, and one live inbox flow checks the
 * reports read what the inbox actually writes.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  conversation,
  message,
  organization,
  team,
  teamMember,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import {
  REOPEN_SYSTEM_MESSAGES,
  SYSTEM_MESSAGES,
  transitionConversation,
} from "../modules/escalation/handoff";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

interface Timing {
  count: number;
  averageSeconds: number | null;
  medianSeconds: number | null;
}

interface PerformanceRow {
  id: string;
  name: string;
  conversations: number;
  firstResponse: Timing;
  resolution: Timing;
  csat: { up: number; down: number };
}

interface PerformanceReport {
  range: {
    from: string;
    to: string;
    timeZone: string;
    start: string;
    end: string;
  };
  staff: PerformanceRow[];
  teams: PerformanceRow[];
}

async function signIn(label: string): Promise<Actor> {
  const email = `perf-${label}-${RUN_ID}@example.com`;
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

function call(
  actor: Actor | null,
  path: string,
  method = "GET",
  body?: unknown,
) {
  return appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(actor ? { cookie: actor.cookie } : {}),
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const res = await call(owner, "/api/auth/organization/create", "POST", {
    name: slug,
    slug,
  });
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  return id;
}

async function createTeam(workspaceId: string, name: string, members: Actor[]) {
  const [row] = await db
    .insert(team)
    .values({
      id: generateId(),
      name,
      organizationId: workspaceId,
      createdAt: new Date(),
    })
    .returning();
  await db.insert(teamMember).values(
    members.map((m) => ({
      id: generateId(),
      teamId: row!.id,
      userId: m.id,
      createdAt: new Date(),
    })),
  );
  return row!.id;
}

const at = (iso: string) => new Date(iso);

const performance = (orgId: string, query: string) =>
  `/api/organizations/${orgId}/overview/performance?${query}`;

let owner: Actor;
let staff1: Actor;
let staff2: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;
let sales: string;
let support: string;
let teamB: string;

async function seedConversation(
  values: Partial<typeof conversation.$inferInsert> & { createdAt: Date },
) {
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: orgA,
      agentId: agentA,
      visitorId: `vis-${crypto.randomUUID().slice(0, 8)}`,
      channel: "widget",
      status: "closed",
      ...values,
    })
    .returning();
  return row!.id;
}

/** A staff reply (`human` message) by `actor` at `iso`. */
const reply = (conversationId: string, actor: Actor, iso: string) => ({
  conversationId,
  senderType: "human" as const,
  senderRef: actor.id,
  content: "staff reply",
  createdAt: at(iso),
});

/** A handoff transition's `system` message, as the state machine writes. */
const system = (
  conversationId: string,
  content: string,
  iso: string,
  actor?: Actor,
) => ({
  conversationId,
  senderType: "system" as const,
  senderRef: actor?.id ?? null,
  content,
  createdAt: at(iso),
});

describe("Issue #519: staff and team performance reports", () => {
  beforeAll(async () => {
    [owner, staff1, staff2, ownerB] = await Promise.all([
      signIn("owner"),
      signIn("staff-1"),
      signIn("staff-2"),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(owner, `perf-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `perf-b-${RUN_ID}`);
    // Workspace A counts days in Riyadh (UTC+3), B in UTC.
    await db
      .update(organization)
      .set({ timeZone: "Asia/Riyadh" })
      .where(eq(organization.id, orgA));
    await db
      .update(organization)
      .set({ timeZone: "UTC" })
      .where(eq(organization.id, orgB));
    // One at a time: the members are listed in this order.
    for (const s of [staff1, staff2]) {
      await auth.api.addMember({
        body: { userId: s.id, organizationId: orgA, role: "member" },
      });
    }
    // staff-1 works in both workspaces: B's numbers never reach A's report.
    await auth.api.addMember({
      body: { userId: staff1.id, organizationId: orgB, role: "member" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: `perf-a-${RUN_ID}` },
        { workspaceId: orgB, name: "B", slug: `perf-b-${RUN_ID}` },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
    sales = await createTeam(orgA, "=Sales", [staff1]);
    support = await createTeam(orgA, "Support", [staff2]);
    teamB = await createTeam(orgB, "B team", [staff1]);

    // Range 2030-06-10..2030-06-11 in Riyadh is
    // [2030-06-09T21:00Z, 2030-06-11T21:00Z).
    const c1 = await seedConversation({
      teamId: sales,
      assignedUserId: staff1.id,
      createdAt: at("2030-06-10T08:00:00Z"),
      csatRating: "up",
      csatAt: at("2030-06-10T09:30:00Z"),
    });
    const c2 = await seedConversation({
      teamId: sales,
      assignedUserId: staff2.id,
      channel: "email",
      createdAt: at("2030-06-10T10:00:00Z"),
      csatRating: "down",
      csatAt: at("2030-06-10T12:05:00Z"),
    });
    const c3 = await seedConversation({
      teamId: support,
      assignedUserId: staff2.id,
      createdAt: at("2030-06-09T20:00:00Z"),
    });
    const c4 = await seedConversation({
      teamId: support,
      assignedUserId: staff2.id,
      createdAt: at("2030-06-11T05:00:00Z"),
      csatRating: "up",
      csatAt: at("2030-06-11T15:25:00Z"),
    });
    const c5 = await seedConversation({
      teamId: sales,
      assignedUserId: staff1.id,
      createdAt: at("2030-06-11T20:50:00Z"),
    });
    const c6 = await seedConversation({
      createdAt: at("2030-06-09T20:59:00Z"),
    });
    const c7 = await seedConversation({
      channel: "playground",
      teamId: sales,
      assignedUserId: staff1.id,
      createdAt: at("2030-06-10T08:00:00Z"),
      csatRating: "down",
      csatAt: at("2030-06-10T09:00:00Z"),
    });
    const c8 = await seedConversation({
      channel: "whatsapp",
      createdAt: at("2030-06-10T07:00:00Z"),
    });
    const [cb] = await db
      .insert(conversation)
      .values({
        workspaceId: orgB,
        agentId: agentB,
        visitorId: "vis-b",
        channel: "widget",
        status: "closed",
        teamId: teamB,
        assignedUserId: staff1.id,
        createdAt: at("2030-06-10T12:00:00Z"),
        csatRating: "up",
        csatAt: at("2030-06-10T13:05:00Z"),
      })
      .returning();

    const { escalate, takeover, close } = SYSTEM_MESSAGES;
    const [reopen] = REOPEN_SYSTEM_MESSAGES;
    await db.insert(message).values([
      // c1: handed off 08:10, staff-1 answers 08:15 (300 s), resolved by
      // staff-1 at 09:10 (4200 s). An automatic appointment notice sent in
      // staff-2's name is not a reply.
      { ...system(c1, escalate, "2030-06-10T08:10:00Z") },
      {
        ...reply(c1, staff2, "2030-06-10T08:12:00Z"),
        metadata: { appointmentNotice: { key: "confirmed" } },
      },
      reply(c1, staff1, "2030-06-10T08:15:00Z"),
      reply(c1, staff1, "2030-06-10T08:20:00Z"),
      system(c1, close, "2030-06-10T09:10:00Z", staff1),
      // c2: no handoff (legacy row): timed from the start. staff-2 answers
      // at 10:20 (1200 s), staff-1 helps at 10:30, staff-2 resolves at
      // 12:00 (7200 s). A visitor or AI message is not a staff reply.
      {
        conversationId: c2,
        senderType: "visitor",
        content: "hi",
        createdAt: at("2030-06-10T10:00:00Z"),
      },
      {
        conversationId: c2,
        senderType: "agent",
        content: "ai",
        createdAt: at("2030-06-10T10:01:00Z"),
      },
      reply(c2, staff2, "2030-06-10T10:20:00Z"),
      reply(c2, staff1, "2030-06-10T10:30:00Z"),
      system(c2, close, "2030-06-10T12:00:00Z", staff2),
      // c3: first answered before the range (not a first response in it),
      // answered again and resolved inside it (14 h from the start).
      system(c3, escalate, "2030-06-09T20:05:00Z"),
      system(c3, takeover, "2030-06-09T20:30:00Z", staff2),
      reply(c3, staff2, "2030-06-09T20:40:00Z"),
      reply(c3, staff2, "2030-06-10T09:00:00Z"),
      system(c3, close, "2030-06-10T10:00:00Z", staff2),
      // c4: handed off 05:01, taken over and answered by staff-2 at 05:03
      // (120 s from the handoff), resolved 05:30 (1800 s). Reopened at
      // 15:00 and resolved again by staff-1 at 15:20 (1200 s from the
      // reopen).
      system(c4, escalate, "2030-06-11T05:01:00Z"),
      system(c4, takeover, "2030-06-11T05:02:00Z", staff2),
      reply(c4, staff2, "2030-06-11T05:03:00Z"),
      system(c4, close, "2030-06-11T05:30:00Z", staff2),
      system(c4, reopen!, "2030-06-11T15:00:00Z"),
      system(c4, escalate, "2030-06-11T15:05:00Z"),
      system(c4, close, "2030-06-11T15:20:00Z", staff1),
      // c5: answered at midnight Riyadh time on the 12th: outside.
      system(c5, escalate, "2030-06-11T20:55:00Z"),
      reply(c5, staff1, "2030-06-11T21:00:00Z"),
      // c6: answered at midnight Riyadh time on the 10th: inside (60 s).
      reply(c6, staff1, "2030-06-09T21:00:00Z"),
      // c7: the playground never counts.
      system(c7, escalate, "2030-06-10T08:01:00Z"),
      reply(c7, staff1, "2030-06-10T08:02:00Z"),
      system(c7, close, "2030-06-10T08:30:00Z", staff1),
      // c8: a WhatsApp campaign (#531) the owner sent is not a reply.
      {
        ...reply(c8, owner, "2030-06-10T07:00:01Z"),
        metadata: { campaignId: "campaign" },
      },
      // Workspace B: staff-1 answers in 600 s and resolves in 3600 s.
      reply(cb!.id, staff1, "2030-06-10T12:10:00Z"),
      system(cb!.id, close, "2030-06-10T13:00:00Z", staff1),
    ]);
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("matches the seeded fixture per staff member and per team", async () => {
    const res = await call(
      owner,
      performance(orgA, "from=2030-06-10&to=2030-06-11"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const report = (await res.json()) as PerformanceReport;

    expect(report.range).toEqual({
      from: "2030-06-10",
      to: "2030-06-11",
      timeZone: "Asia/Riyadh",
      start: "2030-06-09T21:00:00.000Z",
      end: "2030-06-11T21:00:00.000Z",
    });
    expect(report.staff).toEqual([
      {
        id: owner.id,
        name: "owner",
        conversations: 0,
        firstResponse: { count: 0, averageSeconds: null, medianSeconds: null },
        resolution: { count: 0, averageSeconds: null, medianSeconds: null },
        csat: { up: 0, down: 0 },
      },
      {
        id: staff1.id,
        name: "staff-1",
        // c1, c2, c6.
        conversations: 3,
        // c1 300 s, c6 60 s.
        firstResponse: { count: 2, averageSeconds: 180, medianSeconds: 180 },
        // c1 4200 s, c4's second resolution 1200 s.
        resolution: { count: 2, averageSeconds: 2700, medianSeconds: 2700 },
        // c1 (assigned).
        csat: { up: 1, down: 0 },
      },
      {
        id: staff2.id,
        name: "staff-2",
        // c2, c3, c4.
        conversations: 3,
        // c2 1200 s, c4 120 s.
        firstResponse: { count: 2, averageSeconds: 660, medianSeconds: 660 },
        // c2 7200 s, c3 50400 s, c4 1800 s.
        resolution: { count: 3, averageSeconds: 19_800, medianSeconds: 7200 },
        // c2 down, c4 up (assigned).
        csat: { up: 1, down: 1 },
      },
    ]);
    expect(report.teams).toEqual([
      {
        id: sales,
        name: "=Sales",
        // c1, c2.
        conversations: 2,
        firstResponse: { count: 2, averageSeconds: 750, medianSeconds: 750 },
        resolution: { count: 2, averageSeconds: 5700, medianSeconds: 5700 },
        csat: { up: 1, down: 1 },
      },
      {
        id: support,
        name: "Support",
        // c3, c4.
        conversations: 2,
        firstResponse: { count: 1, averageSeconds: 120, medianSeconds: 120 },
        // 50400, 1800, 1200.
        resolution: { count: 3, averageSeconds: 17_800, medianSeconds: 1800 },
        csat: { up: 1, down: 0 },
      },
    ]);
  }, 30_000);

  it("times each handoff afresh after a reopen or a return to the AI", async () => {
    // Range 2030-07-20 in Riyadh is [2030-07-19T21:00Z, 2030-07-20T21:00Z).
    const [d1, d2, d3] = await Promise.all([
      seedConversation({
        teamId: support,
        createdAt: at("2030-07-01T08:00:00Z"),
      }),
      seedConversation({
        teamId: support,
        createdAt: at("2030-07-01T08:00:00Z"),
      }),
      seedConversation({
        teamId: support,
        createdAt: at("2030-07-20T05:00:00Z"),
      }),
    ]);
    const { escalate, takeover, resume_ai, close } = SYSTEM_MESSAGES;
    const [reopen] = REOPEN_SYSTEM_MESSAGES;
    await db.insert(message).values([
      // d1: handed off on the 1st and resolved with no reply. Reopened on
      // the 20th, handed off at 10:01 and answered by staff-1 at 10:03:
      // 120 s, not the 19 days since the first handoff.
      system(d1, escalate, "2030-07-01T08:01:00Z"),
      system(d1, close, "2030-07-01T09:00:00Z", staff1),
      system(d1, reopen!, "2030-07-20T10:00:00Z"),
      system(d1, escalate, "2030-07-20T10:01:00Z"),
      system(d1, takeover, "2030-07-20T10:02:00Z", staff1),
      reply(d1, staff1, "2030-07-20T10:03:00Z"),
      // d2: answered on the 1st (outside the range). Reopened on the 20th,
      // handed off at 11:10, taken over and answered by staff-2 at 11:15
      // (one transaction, one time): 300 s, counted although the
      // conversation had an earlier staff reply.
      system(d2, escalate, "2030-07-01T08:01:00Z"),
      system(d2, takeover, "2030-07-01T08:05:00Z", staff2),
      reply(d2, staff2, "2030-07-01T08:05:00Z"),
      system(d2, close, "2030-07-01T09:00:00Z", staff2),
      system(d2, reopen!, "2030-07-20T11:00:00Z"),
      system(d2, escalate, "2030-07-20T11:10:00Z"),
      system(d2, takeover, "2030-07-20T11:15:00Z", staff2),
      reply(d2, staff2, "2030-07-20T11:15:00Z"),
      // d3: handed off at 05:01 and back to the AI at 05:30 with no reply.
      // Handed off again at 12:00 and answered by staff-1 at 12:01: 60 s.
      // staff-2's later reply is not a first response.
      system(d3, escalate, "2030-07-20T05:01:00Z"),
      system(d3, resume_ai, "2030-07-20T05:30:00Z", staff1),
      system(d3, escalate, "2030-07-20T12:00:00Z"),
      system(d3, takeover, "2030-07-20T12:01:00Z", staff1),
      reply(d3, staff1, "2030-07-20T12:01:00Z"),
      reply(d3, staff2, "2030-07-20T12:10:00Z"),
    ]);

    const res = await call(
      owner,
      performance(orgA, "from=2030-07-20&to=2030-07-20"),
    );
    expect(res.status).toBe(200);
    const report = (await res.json()) as PerformanceReport;
    const staffRow = (id: string) => report.staff.find((s) => s.id === id);
    // d1 120 s, d3 60 s.
    expect(staffRow(staff1.id)).toMatchObject({
      conversations: 2,
      firstResponse: { count: 2, averageSeconds: 90, medianSeconds: 90 },
    });
    // d2 300 s.
    expect(staffRow(staff2.id)).toMatchObject({
      conversations: 2,
      firstResponse: { count: 1, averageSeconds: 300, medianSeconds: 300 },
    });
    expect(report.teams.find((t) => t.id === support)).toMatchObject({
      conversations: 3,
      firstResponse: { count: 3, averageSeconds: 160, medianSeconds: 120 },
    });
  }, 30_000);

  it("exports the same numbers as CSV, formula-safe", async () => {
    const res = await call(
      owner,
      `/api/organizations/${orgA}/overview/performance/export?from=2030-06-10&to=2030-06-11`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="team-performance-2030-06-10-2030-06-11.csv"',
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    const lines = (await res.text()).split("\r\n");
    expect(lines.slice(0, 6)).toEqual([
      "metric,value",
      "from,2030-06-10",
      "to,2030-06-11",
      "time_zone,Asia/Riyadh",
      "",
      "type,id,name,conversations,first_responses,first_response_avg_seconds,first_response_median_seconds,resolutions,resolution_avg_seconds,resolution_median_seconds,csat_up,csat_down",
    ]);
    expect(lines).toContain(`staff,${owner.id},owner,0,0,,,0,,,0,0`);
    expect(lines).toContain(
      `staff,${staff1.id},staff-1,3,2,180,180,2,2700,2700,1,0`,
    );
    expect(lines).toContain(
      `staff,${staff2.id},staff-2,3,2,660,660,3,19800,7200,1,1`,
    );
    expect(lines).toContain(
      `team,${sales},'=Sales,2,2,750,750,2,5700,5700,1,1`,
    );
    expect(lines).toContain(
      `team,${support},Support,2,1,120,120,3,17800,1800,1,0`,
    );
    expect(lines.at(-1)).toBe("");
  }, 30_000);

  it("keeps each workspace's numbers in that workspace", async () => {
    const res = await call(
      ownerB,
      performance(orgB, "from=2030-06-10&to=2030-06-11"),
    );
    expect(res.status).toBe(200);
    const report = (await res.json()) as PerformanceReport;
    expect(report.range).toMatchObject({
      timeZone: "UTC",
      start: "2030-06-10T00:00:00.000Z",
      end: "2030-06-12T00:00:00.000Z",
    });
    expect(report.staff.map((row) => row.id)).toEqual([ownerB.id, staff1.id]);
    expect(report.staff[1]).toEqual({
      id: staff1.id,
      name: "staff-1",
      conversations: 1,
      firstResponse: { count: 1, averageSeconds: 600, medianSeconds: 600 },
      resolution: { count: 1, averageSeconds: 3600, medianSeconds: 3600 },
      csat: { up: 1, down: 0 },
    });
    expect(report.teams.map((row) => row.id)).toEqual([teamB]);

    // Another workspace's owner reads neither the report nor the export.
    for (const path of [
      performance(orgA, ""),
      `/api/organizations/${orgA}/overview/performance/export`,
    ]) {
      expect((await call(ownerB, path)).status).toBe(403);
      expect((await call(null, path)).status).toBe(401);
    }
  }, 30_000);

  it("lets every member read it, like the rest of Analytics", async () => {
    const res = await call(
      staff2,
      performance(orgA, "from=2030-06-10&to=2030-06-11"),
    );
    expect(res.status).toBe(200);
    const report = (await res.json()) as PerformanceReport;
    expect(report.staff).toHaveLength(3);
  }, 30_000);

  it("defaults to the last 30 days and rejects a bad range", async () => {
    const res = await call(owner, performance(orgA, ""));
    expect(res.status).toBe(200);
    const { range } = (await res.json()) as PerformanceReport;
    const days =
      (Date.parse(`${range.to}T00:00:00Z`) -
        Date.parse(`${range.from}T00:00:00Z`)) /
      86_400_000;
    expect(days).toBe(29);
    expect(range.timeZone).toBe("Asia/Riyadh");

    for (const query of [
      "from=2030-06-11&to=2030-06-10",
      "from=2029-01-01&to=2030-06-10",
      "from=2030-02-30&to=2030-03-01",
      "from=yesterday",
    ]) {
      expect((await call(owner, performance(orgA, query))).status).toBe(422);
    }
  }, 30_000);

  it("reads what the inbox writes: handoff, reply, resolve", async () => {
    const id = await seedConversation({
      status: "active",
      createdAt: new Date(),
    });
    await transitionConversation({
      workspaceId: orgA,
      conversationId: id,
      event: "escalate",
      actor: { type: "system" },
    });
    const inbox = `/api/organizations/${orgA}/inbox/conversations/${id}`;
    expect(
      (await call(staff2, `${inbox}/messages`, "POST", { content: "Hello" }))
        .status,
    ).toBe(201);
    expect((await call(staff2, `${inbox}/resolve`, "POST")).status).toBe(200);

    const report = (await (
      await call(owner, performance(orgA, ""))
    ).json()) as PerformanceReport;
    const row = report.staff.find((s) => s.id === staff2.id);
    expect(row).toMatchObject({
      conversations: 1,
      firstResponse: { count: 1 },
      resolution: { count: 1 },
    });
    expect(row!.firstResponse.averageSeconds).toBeGreaterThanOrEqual(0);
    expect(row!.firstResponse.averageSeconds).toBeLessThan(60);
  }, 30_000);
});
