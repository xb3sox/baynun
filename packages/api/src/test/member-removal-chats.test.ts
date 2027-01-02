/**
 * The open chats of a person who is no longer in the workspace go back to the
 * team: removed, left, or their account deleted. Through the real routes.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  conversation,
  member,
  message,
  notification,
  organization,
  team,
  teamMember,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { deleteOrganizationMember } from "../modules/admin/organizations/mutations";
import { verifyWorkspaceAuditChain } from "../modules/audit/service";
import { holdAuditChains } from "./audit-chain-hold";

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendEmail: async () => undefined,
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

type Status = (typeof conversation.$inferSelect)["status"];

const post = (path: string, cookie: string, body: unknown) =>
  appRouter.request(`${ORIGIN}/api/auth${path}`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });

async function person(label: string) {
  const email = `release-${label}-${RUN}@example.com`;
  await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  const [row] = await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.email, email))
    .returning({ id: user.id });
  userIds.push(row!.id);
  const res = await post("/sign-in/email", "", { email, password: PASSWORD });
  expect(res.status).toBe(200);
  const cookie = res.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  return { id: row!.id, cookie };
}

async function workspace(label: string) {
  const id = `release-${label}-${RUN}`;
  await db
    .insert(organization)
    .values({ id, name: label, slug: id, createdAt: new Date() });
  orgIds.push(id);
  const [row] = await db
    .insert(agent)
    .values({ workspaceId: id, name: label, slug: id })
    .returning({ id: agent.id });
  return { id, agentId: row!.id };
}

async function join(organizationId: string, userId: string, role = "member") {
  const id = `${organizationId}-${userId}`;
  await db.insert(member).values({
    id,
    organizationId,
    userId,
    role,
    inboxOnline: true,
    createdAt: new Date(),
  });
  return id;
}

async function chat(
  ws: { id: string; agentId: string },
  assignedUserId: string,
  status: Status,
  teamId?: string,
) {
  const isAi = status === "active" || status === "closed";
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: ws.id,
      agentId: ws.agentId,
      visitorId: crypto.randomUUID(),
      channel: "widget",
      status,
      handlingMode: isAi ? "ai" : "human",
      assignedUserId,
      teamId,
    })
    .returning({ id: conversation.id });
  return row!.id;
}

const read = async (id: string) => {
  const [row] = await db
    .select({
      status: conversation.status,
      handlingMode: conversation.handlingMode,
      assignedUserId: conversation.assignedUserId,
    })
    .from(conversation)
    .where(eq(conversation.id, id));
  return row;
};

const waiting = {
  status: "waiting",
  handlingMode: "human",
  assignedUserId: null,
};

const actionsOn = async (id: string) =>
  (
    await db
      .select({ action: auditEvent.action })
      .from(auditEvent)
      .where(eq(auditEvent.resourceId, id))
      .orderBy(auditEvent.sequenceNumber)
  ).map(({ action }) => action);

const reasonOf = async (id: string) =>
  (
    await db
      .select({ reason: conversation.escalationReason })
      .from(conversation)
      .where(eq(conversation.id, id))
  )[0]?.reason;

const alertsOn = (id: string) =>
  db
    .select({ type: notification.type })
    .from(notification)
    .where(eq(notification.resourceRef, id));

let owner: { id: string; cookie: string };
let a: { id: string; agentId: string };
let b: { id: string; agentId: string };

beforeAll(async () => {
  owner = await person("owner");
  a = await workspace("a");
  b = await workspace("b");
  await join(a.id, owner.id, "owner");
  await join(b.id, owner.id, "owner");
});

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, orgIds));
  await db.delete(user).where(inArray(user.id, userIds));
});

const remove = (memberId: string, organizationId = a.id) =>
  post("/organization/remove-member", owner.cookie, {
    organizationId,
    memberIdOrEmail: memberId,
  });

describe("chats of a person who left the workspace", () => {
  it("go back to waiting with nobody assigned when they are removed", async () => {
    const staff = await person("removed");
    const memberId = await join(a.id, staff.id);
    await join(b.id, staff.id);
    const handled = await chat(a, staff.id, "human_handling");
    const queued = await chat(a, staff.id, "waiting");
    const answeredByAi = await chat(a, staff.id, "active");
    const closed = await chat(a, staff.id, "closed");
    const ofOwner = await chat(a, owner.id, "human_handling");
    const elsewhere = await chat(b, staff.id, "human_handling");

    expect((await remove(memberId)).status).toBe(200);

    expect(await read(handled)).toEqual(waiting);
    expect(await read(queued)).toEqual(waiting);
    expect(await read(answeredByAi)).toEqual({
      status: "active",
      handlingMode: "ai",
      assignedUserId: null,
    });
    expect((await read(closed))?.assignedUserId).toBe(staff.id);
    expect((await read(ofOwner))?.assignedUserId).toBe(owner.id);
    expect(await read(elsewhere)).toMatchObject({
      status: "human_handling",
      assignedUserId: staff.id,
    });

    // Staff are told: the bell now, the email if nobody answers.
    expect(await alertsOn(handled)).toEqual([{ type: "escalation" }]);
    expect(await alertsOn(queued)).toEqual([{ type: "escalation" }]);
    const [marker] = await db
      .select({ nextAttemptAt: message.nextAttemptAt })
      .from(message)
      .where(
        and(
          eq(message.conversationId, handled),
          eq(message.senderType, "system"),
        ),
      );
    expect(marker?.nextAttemptAt).not.toBeNull();

    expect(await actionsOn(handled)).toEqual([
      "conversation.unassign",
      "conversation.release",
    ]);
    expect(await actionsOn(queued)).toEqual(["conversation.unassign"]);
    expect(await actionsOn(closed)).toEqual([]);
    expect((await verifyWorkspaceAuditChain(a.id)).valid).toBe(true);
  });

  it("say why: the teammate left, whatever the customer asked before", async () => {
    const staff = await person("reason");
    const memberId = await join(a.id, staff.id);
    const handled = await chat(a, staff.id, "human_handling");
    const queued = await chat(a, staff.id, "waiting");
    await db
      .update(conversation)
      .set({ escalationReason: "user_request" })
      .where(inArray(conversation.id, [handled, queued]));

    expect((await remove(memberId)).status).toBe(200);

    expect(await reasonOf(handled)).toBe("left_workspace");
    // Nobody had answered this one: the customer still waits for that.
    expect(await reasonOf(queued)).toBe("user_request");
  });

  it("go to the next person of their team, as any waiting chat", async () => {
    const staff = await person("in-team");
    const memberId = await join(a.id, staff.id);
    const teamId = `release-team-${RUN}`;
    await db.insert(team).values({
      id: teamId,
      name: "Support",
      organizationId: a.id,
      createdAt: new Date(),
    });
    await db.insert(teamMember).values(
      [staff.id, owner.id].map((userId) => ({
        id: `${teamId}-${userId}`,
        teamId,
        userId,
      })),
    );
    const handled = await chat(a, staff.id, "human_handling", teamId);

    expect((await remove(memberId)).status).toBe(200);

    expect(await read(handled)).toEqual({
      ...waiting,
      assignedUserId: owner.id,
    });
  });

  it("go back to waiting when Baynun's staff remove them", async () => {
    const staff = await person("removed-by-staff");
    const memberId = await join(a.id, staff.id);
    const handled = await chat(a, staff.id, "human_handling");

    await deleteOrganizationMember({
      id: memberId,
      organizationId: a.id,
      actor: { userId: owner.id },
    });

    expect(await read(handled)).toEqual(waiting);
  });

  it("go back to waiting when they leave", async () => {
    const staff = await person("leaver");
    await join(a.id, staff.id);
    const handled = await chat(a, staff.id, "human_handling");

    const res = await post("/organization/leave", staff.cookie, {
      organizationId: a.id,
    });

    expect(res.status).toBe(200);
    expect(await read(handled)).toEqual(waiting);
  });

  it("go back to waiting when their account is deleted", async () => {
    const staff = await person("deleted");
    await join(a.id, staff.id);
    const handled = await chat(a, staff.id, "human_handling");
    const closed = await chat(a, staff.id, "closed");

    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteUser(staff.id);

    expect(await read(handled)).toEqual(waiting);
    expect((await read(closed))?.status).toBe("closed");
  });

  it("stay as they are when the removal is refused", async () => {
    const staff = await person("kept");
    const other = await person("not-allowed");
    const memberId = await join(a.id, staff.id);
    await join(a.id, other.id);
    const handled = await chat(a, staff.id, "human_handling");

    const res = await post("/organization/remove-member", other.cookie, {
      organizationId: a.id,
      memberIdOrEmail: memberId,
    });

    expect(res.status).toBeGreaterThan(399);
    expect(await read(handled)).toMatchObject({
      status: "human_handling",
      assignedUserId: staff.id,
    });
  });

  it("does not deadlock with an audited write on the same chat", async () => {
    const staff = await person("busy");
    const memberId = await join(a.id, staff.id);
    const handled = await chat(a, staff.id, "human_handling");
    // The close takes the chat, then queues on the audit chain; the release
    // then waits for the chat and must hold nothing the close needs.
    const hold = await holdAuditChains([a.id]);
    const close = appRouter.request(
      `${ORIGIN}/api/organizations/${a.id}/inbox/conversations/${handled}/resolve`,
      {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          cookie: owner.cookie,
        },
      },
    );
    await hold.waitFor(1);
    const removed = remove(memberId);
    await hold.waitFor(2);
    hold.release();
    await hold.done;

    expect((await close).status).toBe(200);
    expect((await removed).status).toBe(200);
    expect((await read(handled))?.status).toBe("closed");
  });
});
