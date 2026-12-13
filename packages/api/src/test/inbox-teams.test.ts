/**
 * Issue #478: inbox teams and automatic assignment. Teams are Better Auth
 * organization teams; real HTTP calls through `appRouter` with Better Auth
 * sessions, plus the AI handoff transition the chat pipeline runs.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  conversation,
  member,
  organization,
  teamMember,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import { transitionConversation } from "../modules/escalation/handoff";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

interface TeamsResponse {
  teams: { id: string; name: string; memberIds: string[] }[];
  staff: {
    userId: string;
    online: boolean;
    maxOpenConversations: number | null;
    openConversations: number;
  }[];
  agents: { id: string; defaultTeamId: string | null }[];
}

interface Summary {
  id: string;
  assignee: { id: string } | null;
  team: { id: string; name: string } | null;
}

async function signIn(label: string): Promise<Actor> {
  const email = `teams-${label}-${RUN_ID}@example.com`;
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

async function createTeam(
  actor: Actor,
  organizationId: string,
  name: string,
): Promise<string> {
  const res = await call(actor, "POST", "/api/auth/organization/create-team", {
    name,
    organizationId,
  });
  return (await json<{ id: string }>(res, 200)).id;
}

function addToTeam(
  actor: Actor,
  organizationId: string,
  teamId: string,
  userId: string,
) {
  return call(actor, "POST", "/api/auth/organization/add-team-member", {
    organizationId,
    teamId,
    userId,
  });
}

const inbox = (orgId: string) => `/api/organizations/${orgId}/inbox`;

let owner: Actor;
let admin: Actor;
let staff1: Actor;
let staff2: Actor;
let staff3: Actor;
let ownerB: Actor;
let staffB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;

async function seedConversation(
  workspaceId: string,
  values: Partial<typeof conversation.$inferInsert> = {},
) {
  const status = values.status ?? "waiting";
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

const setOnline = (actor: Actor, online: boolean) =>
  json(call(actor, "PUT", `${inbox(orgA)}/availability`, { online }), 200);

const teamsOf = (actor: Actor, orgId: string) =>
  json<TeamsResponse>(call(actor, "GET", `${inbox(orgId)}/teams`), 200);

async function read(id: string) {
  const [row] = await db
    .select({
      status: conversation.status,
      teamId: conversation.teamId,
      assignedUserId: conversation.assignedUserId,
    })
    .from(conversation)
    .where(eq(conversation.id, id));
  return row;
}

async function auditActions(workspaceId: string, resourceId: string) {
  const rows = await db
    .select({ action: auditEvent.action })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.resourceId, resourceId),
      ),
    );
  return rows.map((r) => r.action);
}

describe("Issue #478: inbox teams and automatic assignment", () => {
  beforeAll(async () => {
    [owner, admin, staff1, staff2, staff3, ownerB, staffB] = await Promise.all([
      signIn("owner"),
      signIn("admin"),
      signIn("staff-1"),
      signIn("staff-2"),
      signIn("staff-3"),
      signIn("owner-b"),
      signIn("staff-b"),
    ]);
    orgA = await createOrg(owner, `teams-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `teams-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: admin.id, organizationId: orgA, role: "admin" },
    });
    // One at a time: the members are listed in this order.
    for (const s of [staff1, staff2, staff3]) {
      await auth.api.addMember({
        body: { userId: s.id, organizationId: orgA, role: "member" },
      });
    }
    await auth.api.addMember({
      body: { userId: staffB.id, organizationId: orgB, role: "member" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "teams-a" },
        { workspaceId: orgB, name: "B", slug: "teams-b" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("owners and admins create teams and add members; members cannot", async () => {
    // A new workspace starts without teams.
    expect((await teamsOf(owner, orgA)).teams).toEqual([]);

    const sales = await createTeam(owner, orgA, "Sales");
    await createTeam(admin, orgA, "Support");
    const rogue = await call(
      staff1,
      "POST",
      "/api/auth/organization/create-team",
      { name: "Rogue", organizationId: orgA },
    );
    expect(rogue.status).toBe(403);

    await json(addToTeam(admin, orgA, sales, staff1.id), 200);
    expect((await addToTeam(staff2, orgA, sales, staff2.id)).status).toBe(403);

    // Every member reads the teams (inbox filter and routing).
    const res = await teamsOf(staff2, orgA);
    expect(res.teams.map((t) => t.name)).toEqual(["Sales", "Support"]);
    expect(res.teams.find((t) => t.id === sales)?.memberIds).toEqual([
      staff1.id,
    ]);
    expect(res.staff.map((s) => s.userId)).toEqual(
      expect.arrayContaining([owner.id, admin.id, staff1.id, staff2.id]),
    );
    expect(res.staff.find((s) => s.userId === staff1.id)).toMatchObject({
      online: false,
      maxOpenConversations: null,
      openConversations: 0,
    });
    expect(res.agents).toEqual([
      { id: agentA, name: "A", defaultTeamId: null },
    ]);
  });

  it("keeps teams and their conversations inside their workspace", async () => {
    const teamA = await createTeam(owner, orgA, "Iso A");
    const teamB = await createTeam(ownerB, orgB, "Iso B");

    // Another workspace's owner cannot read, create in or staff these teams.
    expect((await call(ownerB, "GET", `${inbox(orgA)}/teams`)).status).toBe(
      403,
    );
    const foreignCreate = await call(
      ownerB,
      "POST",
      "/api/auth/organization/create-team",
      { name: "Intruder", organizationId: orgA },
    );
    expect(foreignCreate.status).toBe(403);
    expect((await addToTeam(owner, orgA, teamB, staff1.id)).status).toBe(400);
    expect((await addToTeam(owner, orgA, teamA, staffB.id)).status).toBe(400);
    expect((await addToTeam(ownerB, orgB, teamA, staffB.id)).status).toBe(400);
    expect((await teamsOf(owner, orgA)).teams.map((t) => t.id)).not.toContain(
      teamB,
    );

    // A conversation or agent never joins another workspace's team: not by
    // API, and not in the database (composite tenant FKs).
    const conv = await seedConversation(orgA);
    await json(
      call(owner, "POST", `${inbox(orgA)}/conversations/${conv.id}/team`, {
        teamId: teamB,
      }),
      404,
    );
    await expect(
      db
        .update(conversation)
        .set({ teamId: teamB })
        .where(eq(conversation.id, conv.id)),
    ).rejects.toMatchObject({
      cause: { constraint_name: "conversation_team_workspace_fk" },
    });
    await json(
      call(owner, "PUT", `${inbox(orgA)}/agents/${agentA}/default-team`, {
        teamId: teamB,
      }),
      404,
    );
    await json(
      call(owner, "PUT", `${inbox(orgA)}/agents/${agentB}/default-team`, {
        teamId: teamA,
      }),
      404,
    );
    await expect(
      db
        .update(agent)
        .set({ defaultTeamId: teamB })
        .where(eq(agent.id, agentA)),
    ).rejects.toMatchObject({
      cause: { constraint_name: "agent_default_team_workspace_fk" },
    });

    // Filtering by another workspace's team lists nothing from it.
    const convB = await seedConversation(orgB, { teamId: teamB });
    const list = await json<{ conversations: Summary[] }>(
      call(owner, "GET", `${inbox(orgA)}/conversations?teamId=${teamB}`),
      200,
    );
    expect(list.conversations.map((c) => c.id)).not.toContain(convB.id);
    expect(list.conversations).toEqual([]);

    // Capacity is only set for this workspace's members.
    await json(
      call(owner, "PATCH", `${inbox(orgA)}/staff/${staffB.id}`, {
        maxOpenConversations: 3,
      }),
      404,
    );

    // Auto-assignment only picks members of the conversation's workspace,
    // even if a team row names someone else (written past Better Auth).
    await db.insert(teamMember).values({
      id: generateId(),
      teamId: teamA,
      userId: staffB.id,
      createdAt: new Date(0),
    });
    await db
      .update(member)
      .set({ inboxOnline: true })
      .where(eq(member.userId, staffB.id));
    const routed = await json<{ conversation: Summary }>(
      call(owner, "POST", `${inbox(orgA)}/conversations/${conv.id}/team`, {
        teamId: teamA,
      }),
      200,
    );
    expect(routed.conversation.team?.id).toBe(teamA);
    expect(routed.conversation.assignee).toBeNull();
  });

  it("assigns a conversation to a team and filters the inbox by team", async () => {
    const sales = await createTeam(owner, orgA, "Filter sales");
    const routed = await seedConversation(orgA, { status: "active" });
    const other = await seedConversation(orgA, { status: "active" });

    const res = await json<{ conversation: Summary }>(
      call(staff1, "POST", `${inbox(orgA)}/conversations/${routed.id}/team`, {
        teamId: sales,
      }),
      200,
    );
    expect(res.conversation.team).toEqual({ id: sales, name: "Filter sales" });

    const listed = async () =>
      (
        await json<{ conversations: Summary[] }>(
          call(staff1, "GET", `${inbox(orgA)}/conversations?teamId=${sales}`),
          200,
        )
      ).conversations.map((c) => c.id);
    expect(await listed()).toEqual([routed.id]);
    expect(await listed()).not.toContain(other.id);

    await json(
      call(staff1, "POST", `${inbox(orgA)}/conversations/${routed.id}/team`, {
        teamId: null,
      }),
      200,
    );
    expect(await listed()).toEqual([]);
    expect(await auditActions(orgA, routed.id)).toEqual([
      "conversation.team",
      "conversation.team",
    ]);
  });

  it("auto-assigns round-robin among online members, skipping anyone at capacity", async () => {
    const rr = await createTeam(owner, orgA, "Round robin");
    for (const s of [staff1, staff2, staff3]) {
      await json(addToTeam(owner, orgA, rr, s.id), 200);
    }
    await setOnline(staff1, true);
    await setOnline(staff2, true);
    await setOnline(staff3, false);

    const route = async () => {
      const conv = await seedConversation(orgA, { status: "waiting" });
      const res = await json<{ conversation: Summary }>(
        call(owner, "POST", `${inbox(orgA)}/conversations/${conv.id}/team`, {
          teamId: rr,
        }),
        200,
      );
      expect(res.conversation.team?.id).toBe(rr);
      return res.conversation.assignee?.id ?? null;
    };

    // Offline staff3 is skipped; the two online members take turns.
    const first = await route();
    const second = await route();
    expect(new Set([first, second])).toEqual(new Set([staff1.id, staff2.id]));
    expect(await route()).toBe(first);
    const [firstActor, secondActor] =
      first === staff1.id ? [staff1, staff2] : [staff2, staff1];

    // Members cannot set capacity; admins can.
    expect(
      (
        await call(staff2, "PATCH", `${inbox(orgA)}/staff/${staff2.id}`, {
          maxOpenConversations: 9,
        })
      ).status,
    ).toBe(403);
    const before = (await teamsOf(admin, orgA)).staff.find(
      (s) => s.userId === secondActor.id,
    );
    expect(before?.openConversations).toBeGreaterThan(0);
    await json(
      call(admin, "PATCH", `${inbox(orgA)}/staff/${secondActor.id}`, {
        maxOpenConversations: before?.openConversations,
      }),
      200,
    );
    // The second member's turn, but they are at capacity: skipped.
    expect(await route()).toBe(firstActor.id);

    // A resolved conversation frees a slot.
    const [held] = await db
      .select({ id: conversation.id })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, orgA),
          eq(conversation.assignedUserId, secondActor.id),
          eq(conversation.teamId, rr),
        ),
      )
      .limit(1);
    await db
      .update(conversation)
      .set({ status: "closed", handlingMode: "ai" })
      .where(eq(conversation.id, held!.id));
    expect(await route()).toBe(secondActor.id);

    // Nobody online with room: it waits unassigned in the team queue.
    await setOnline(firstActor, false);
    expect(await route()).toBeNull();

    // An already assigned conversation keeps its assignee.
    await setOnline(firstActor, true);
    const mine = await seedConversation(orgA, { assignedUserId: staff3.id });
    const kept = await json<{ conversation: Summary }>(
      call(owner, "POST", `${inbox(orgA)}/conversations/${mine.id}/team`, {
        teamId: rr,
      }),
      200,
    );
    expect(kept.conversation.assignee?.id).toBe(staff3.id);
    expect(await auditActions(orgA, mine.id)).not.toContain(
      "conversation.auto_assign",
    );
  });

  it("routes an AI handoff to the agent's default team", async () => {
    const handoff = await createTeam(owner, orgA, "Handoff");
    await json(addToTeam(owner, orgA, handoff, staff3.id), 200);
    await setOnline(staff3, true);

    // Only owners and admins choose an agent's default team.
    const path = `${inbox(orgA)}/agents/${agentA}/default-team`;
    expect((await call(staff1, "PUT", path, { teamId: handoff })).status).toBe(
      403,
    );
    await json(call(admin, "PUT", path, { teamId: handoff }), 200);
    expect(
      (await teamsOf(staff1, orgA)).agents.find((a) => a.id === agentA)
        ?.defaultTeamId,
    ).toBe(handoff);

    const conv = await seedConversation(orgA, { status: "active" });
    await transitionConversation({
      workspaceId: orgA,
      conversationId: conv.id,
      event: "escalate",
      actor: { type: "system" },
      reason: "model:test",
    });
    expect(await read(conv.id)).toEqual({
      status: "waiting",
      teamId: handoff,
      assignedUserId: staff3.id,
    });
    expect(await auditActions(orgA, conv.id)).toEqual(
      expect.arrayContaining([
        "conversation.escalate",
        "conversation.auto_assign",
      ]),
    );

    // A conversation already in a team keeps it on handoff.
    const other = await createTeam(owner, orgA, "Other");
    const routed = await seedConversation(orgA, {
      status: "active",
      teamId: other,
    });
    await transitionConversation({
      workspaceId: orgA,
      conversationId: routed.id,
      event: "escalate",
      actor: { type: "system" },
    });
    expect(await read(routed.id)).toEqual({
      status: "waiting",
      teamId: other,
      assignedUserId: null,
    });

    // Removing the team clears it from the agent and its conversations.
    await json(
      call(owner, "POST", "/api/auth/organization/remove-team", {
        teamId: handoff,
        organizationId: orgA,
      }),
      200,
    );
    expect((await read(conv.id))?.teamId).toBeNull();
    const [agentRow] = await db
      .select({ defaultTeamId: agent.defaultTeamId })
      .from(agent)
      .where(eq(agent.id, agentA));
    expect(agentRow?.defaultTeamId).toBeNull();
  });
});
