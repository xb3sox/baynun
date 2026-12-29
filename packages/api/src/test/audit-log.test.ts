/**
 * The audit log page's data and the team changes in it (#1076), through the
 * real routes. Email is replaced.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  auditEvent,
  invitation,
  member,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  recordAuditEvent,
  verifyWorkspaceAuditChain,
} from "../modules/audit/service";
import { holdAuditChains } from "./audit-chain-hold";

import type { AuditLogPage } from "../modules/audit/log";

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendEmail: async () => undefined,
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN = crypto.randomUUID().slice(0, 8);

interface Person {
  id: string;
  name: string;
  email: string;
  cookie: string;
}

const call = (
  method: string,
  path: string,
  { cookie, body }: { cookie?: string; body?: unknown } = {},
) =>
  appRouter.request(`${ORIGIN}/api${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      "user-agent": "audit-log-test",
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const ok = async <T>(res: Response) => {
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};

const people: Person[] = [];
const workspaceIds: string[] = [];

/** The cookies a browser would hold: the last value of each, none emptied. */
const cookiesOf = (res: Response) => {
  const jar = new Map(
    res.headers.getSetCookie().map((entry) => {
      const [pair = ""] = entry.split(";");
      return [pair.slice(0, pair.indexOf("=")), pair] as const;
    }),
  );
  return [...jar.values()].filter((pair) => !pair.endsWith("=")).join("; ");
};

async function person(label: string, role = "user"): Promise<Person> {
  const email = `audit-${label}-${RUN}@example.com`;
  const name = `Person ${label}`;
  await auth.api.signUpEmail({ body: { email, password: PASSWORD, name } });
  const [row] = await db
    .update(user)
    .set({ emailVerified: true, role })
    .where(eq(user.email, email))
    .returning({ id: user.id });
  const res = await call("POST", "/auth/sign-in/email", {
    body: { email, password: PASSWORD },
  });
  expect(res.status).toBe(200);
  const cookie = cookiesOf(res);
  const created = { id: row!.id, name, email, cookie };
  people.push(created);
  return created;
}

async function workspace(owner: Person) {
  const slug = `audit-${RUN}-${workspaceIds.length}`;
  const { id } = await ok<{ id: string }>(
    await call("POST", "/auth/organization/create", {
      cookie: owner.cookie,
      body: { name: slug, slug },
    }),
  );
  workspaceIds.push(id);
  return id;
}

const invite = (by: Person, organizationId: string, email: string) =>
  call("POST", "/auth/organization/invite-member", {
    cookie: by.cookie,
    body: { organizationId, email, role: "member" },
  });

/** Invited by the owner, then accepted; the member's row id. */
async function join(owner: Person, organizationId: string, who: Person) {
  const { id } = await ok<{ id: string }>(
    await invite(owner, organizationId, who.email),
  );
  const accepted = await ok<{ member: { id: string } }>(
    await call("POST", "/auth/organization/accept-invitation", {
      cookie: who.cookie,
      body: { invitationId: id },
    }),
  );
  return accepted.member.id;
}

const readLog = (by: Person, organizationId: string, query = "") =>
  call("GET", `/organizations/${organizationId}/audit/log${query}`, {
    cookie: by.cookie,
  });

const teamEvents = async (by: Person, organizationId: string) =>
  (await ok<AuditLogPage>(await readLog(by, organizationId))).entries
    .filter(({ action }) => action.startsWith("team."))
    .map(({ action, actor, member: about, role }) => [
      action,
      actor.name ?? actor.kind,
      about,
      role,
    ])
    .reverse();

let owner: Person;
let admin: Person;
let plain: Person;
let stranger: Person;
let staff: Person;
let orgA = "";
let adminMemberId = "";
let plainMemberId = "";

beforeAll(async () => {
  owner = await person("owner");
  admin = await person("admin");
  plain = await person("plain");
  stranger = await person("stranger");
  staff = await person("staff", "admin");
  orgA = await workspace(owner);
  adminMemberId = await join(owner, orgA, admin);
  plainMemberId = await join(owner, orgA, plain);
  await ok(
    await call("POST", "/auth/organization/update-member-role", {
      cookie: owner.cookie,
      body: { organizationId: orgA, memberId: adminMemberId, role: "admin" },
    }),
  );
});

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, workspaceIds));
  await db.delete(user).where(
    inArray(
      user.id,
      people.map(({ id }) => id),
    ),
  );
});

describe("audit log (#1076)", () => {
  it("shows an admin who invited, joined and changed a role", async () => {
    expect(await teamEvents(admin, orgA)).toEqual([
      ["team.invite", owner.name, null, "member"],
      ["team.join", admin.name, null, "member"],
      ["team.invite", owner.name, null, "member"],
      ["team.join", plain.name, null, "member"],
      ["team.role_change", owner.name, admin.name, "admin"],
    ]);
  });

  it("refuses a member, a stranger, another workspace's admin and a guest", async () => {
    const orgB = await workspace(stranger);
    expect((await readLog(plain, orgA)).status).toBe(403);
    expect((await readLog(stranger, orgA)).status).toBe(403);
    expect((await readLog(admin, orgB)).status).toBe(403);
    expect((await call("GET", `/organizations/${orgA}/audit/log`)).status).toBe(
      401,
    );
    expect(await teamEvents(stranger, orgB)).toEqual([]);
  });

  it("records a canceled invitation, a removal and a leave", async () => {
    const org = await workspace(stranger);
    const guest = await person("guest");
    const { id } = await ok<{ id: string }>(
      await invite(stranger, org, `nobody-${RUN}@example.com`),
    );
    await ok(
      await call("POST", "/auth/organization/cancel-invitation", {
        cookie: stranger.cookie,
        body: { invitationId: id },
      }),
    );
    const memberId = await join(stranger, org, guest);
    await ok(
      await call("POST", "/auth/organization/remove-member", {
        cookie: stranger.cookie,
        body: { organizationId: org, memberIdOrEmail: memberId },
      }),
    );
    await join(stranger, org, guest);
    await ok(
      await call("POST", "/auth/organization/leave", {
        cookie: guest.cookie,
        body: { organizationId: org },
      }),
    );

    const events = await teamEvents(stranger, org);
    expect(events.filter(([action]) => action !== "team.invite")).toEqual([
      ["team.revoke", stranger.name, null, "member"],
      ["team.join", guest.name, null, "member"],
      ["team.remove", stranger.name, guest.name, "member"],
      ["team.join", guest.name, null, "member"],
      ["team.leave", guest.name, null, "member"],
    ]);
    expect((await verifyWorkspaceAuditChain(org)).valid).toBe(true);
  });

  it("records nothing for a change that was refused", async () => {
    const before = await teamEvents(owner, orgA);
    const refused = await Promise.all([
      invite(plain, orgA, `x-${RUN}@example.com`),
      call("POST", "/auth/organization/remove-member", {
        cookie: plain.cookie,
        body: { organizationId: orgA, memberIdOrEmail: adminMemberId },
      }),
      call("POST", "/auth/organization/update-member-role", {
        cookie: plain.cookie,
        body: { organizationId: orgA, memberId: plainMemberId, role: "owner" },
      }),
    ]);
    for (const { status } of refused) expect(status).toBeGreaterThan(399);
    expect(await teamEvents(owner, orgA)).toEqual(before);
  });

  it("records changes by Baynun's staff, without their name", async () => {
    const org = await workspace(stranger);
    const guest = await person("managed");
    const memberId = await join(stranger, org, guest);
    const path = `/admin/organizations/${org}/members/${memberId}`;
    const change = { cookie: staff.cookie, body: { role: "admin" } };
    await ok(await call("PATCH", path, change));
    // The same role again is no change.
    await ok(await call("PATCH", path, change));
    await ok(await call("DELETE", path, { cookie: staff.cookie }));

    expect((await teamEvents(stranger, org)).slice(2)).toEqual([
      ["team.role_change", "staff", guest.name, "admin"],
      ["team.remove", "staff", guest.name, "admin"],
    ]);
  });

  it("gives a workspace no details of who at Baynun acted, in any answer", async () => {
    const org = await workspace(stranger);
    const guest = await person("handled");
    const memberId = await join(stranger, org, guest);
    const path = `/admin/organizations/${org}/members/${memberId}`;
    await ok(await call("DELETE", path, { cookie: staff.cookie }));
    await recordAuditEvent({
      workspaceId: org,
      actorId: stranger.id,
      action: "webhook_endpoint.created",
      resourceType: "webhook_endpoint",
      resourceId: "hook-1",
      ipAddress: "203.0.113.9",
      userAgent: "audit-log-test",
      diff: { url: "https://hooks.example.net/T0K3N", reason: "free words" },
    });

    const exported = await call(
      "POST",
      `/organizations/${org}/privacy/export`,
      { cookie: stranger.cookie },
    );
    expect(exported.status).toBe(200);
    const { auditEvents } = (await exported.json()) as {
      auditEvents: unknown[];
    };
    const { events } = await ok<{ events: unknown[] }>(
      await call("GET", `/organizations/${org}/audit`, {
        cookie: stranger.cookie,
      }),
    );
    const { entries } = await ok<AuditLogPage>(await readLog(stranger, org));
    for (const answer of [auditEvents, events, entries]) {
      expect(answer).toContainEqual(
        expect.objectContaining({
          action: "team.remove",
          actor: { kind: "staff", name: null, onBehalfOf: null },
          member: guest.name,
          role: "member",
        }),
      );
      expect(answer).toContainEqual(
        expect.objectContaining({
          action: "webhook_endpoint.created",
          actor: { kind: "person", name: stranger.name, onBehalfOf: null },
        }),
      );
      const text = JSON.stringify(answer);
      for (const hidden of [
        staff.id,
        staff.name,
        "audit-log-test",
        "203.0.113.9",
        "hooks.example.net",
        "free words",
      ]) {
        expect(text).not.toContain(hidden);
      }
    }
  });

  it("never takes the support mark from the details of an event", async () => {
    const org = await workspace(stranger);
    await recordAuditEvent({
      workspaceId: org,
      actorId: stranger.id,
      action: "agent.update",
      resourceType: "agent",
      resourceId: "agent-1",
      diff: { isSupport: true, onBehalfOf: owner.id, name: "Bot" },
    });
    const { entries } = await ok<AuditLogPage>(await readLog(stranger, org));
    expect(entries[0]?.actor).toEqual({
      kind: "person",
      name: stranger.name,
      onBehalfOf: null,
    });
  });

  it("gives Baynun's own admins the full entries, and nobody else", async () => {
    const path = `/admin/organizations/${orgA}/audit`;
    for (const { cookie } of [owner, admin, plain, stranger]) {
      expect((await call("GET", path, { cookie })).status).toBe(403);
    }
    const { events } = await ok<{ events: unknown[] }>(
      await call("GET", path, { cookie: staff.cookie }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        workspaceId: orgA,
        action: "team.invite",
        actorId: owner.id,
        userAgent: "audit-log-test",
        diff: { role: "member" },
      }),
    );
  });

  it("names Baynun support, not the owner it signed in as", async () => {
    const org = await workspace(stranger);
    const guest = await person("helped");
    const memberId = await join(stranger, org, guest);
    const signedIn = await call("POST", "/auth/admin/impersonate-user", {
      cookie: staff.cookie,
      body: { userId: stranger.id },
    });
    expect(signedIn.status).toBe(200);
    const cookie = cookiesOf(signedIn);
    await ok(
      await call("POST", "/auth/organization/update-member-role", {
        cookie,
        body: { organizationId: org, memberId, role: "admin" },
      }),
    );
    // Support stays support when the person leaves Baynun.
    await db.update(user).set({ role: "user" }).where(eq(user.id, staff.id));
    try {
      const { entries } = await ok<AuditLogPage>(await readLog(stranger, org));
      expect(entries[0]).toMatchObject({
        action: "team.role_change",
        actor: { kind: "staff", name: null, onBehalfOf: stranger.name },
        member: guest.name,
        role: "admin",
      });
    } finally {
      await db.update(user).set({ role: "admin" }).where(eq(user.id, staff.id));
    }
    const [stored] = await db
      .select({ actorId: auditEvent.actorId, diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, org),
          eq(auditEvent.action, "team.role_change"),
        ),
      );
    expect(stored).toEqual({
      actorId: staff.id,
      diff: { role: "admin", isSupport: true, onBehalfOf: stranger.id },
    });
  });

  it("takes the audit chain before the row in a staff change", async () => {
    // The other order can deadlock with a workspace erase (#742).
    const org = await workspace(stranger);
    const base = `/admin/organizations/${org}`;
    const staffCall = async (method: string, path: string, body?: unknown) => {
      const hold = await holdAuditChains([org]);
      const response = call(method, `${base}${path}`, {
        cookie: staff.cookie,
        body,
      });
      try {
        await hold.waitFor(1);
        // Refused when the waiting change already holds one of these rows.
        await db.transaction(async (tx) => {
          await tx
            .select({ id: member.id })
            .from(member)
            .where(eq(member.organizationId, org))
            .for("update", { noWait: true });
          await tx
            .select({ id: invitation.id })
            .from(invitation)
            .where(eq(invitation.organizationId, org))
            .for("update", { noWait: true });
        });
      } finally {
        hold.release();
        await hold.done;
        await response;
      }
      expect((await response).status).toBe(200);
    };

    // One at a time: the free plan has two seats.
    const { id } = await ok<{ id: string }>(
      await invite(stranger, org, `audit-pending-${RUN}@example.com`),
    );
    await staffCall("DELETE", `/invitations/${id}`);
    const memberId = await join(stranger, org, await person("locked"));
    await staffCall("PATCH", `/members/${memberId}`, { role: "admin" });
    await staffCall("DELETE", `/members/${memberId}`);
  });

  it("keeps emails out of the entries and details out of the answer", async () => {
    const stored = await db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.workspaceId, orgA));
    expect(JSON.stringify(stored)).not.toContain("@example.com");
    expect(stored.find(({ action }) => action === "team.invite")).toMatchObject(
      {
        actorId: owner.id,
        userAgent: "audit-log-test",
        diff: { role: "member" },
      },
    );

    await recordAuditEvent({
      workspaceId: orgA,
      actorType: "system",
      action: "lead.captured",
      resourceType: "lead",
      resourceId: "lead-1",
      ipAddress: "203.0.113.7",
      diff: { message: "customer words" },
    });
    const text = await (await readLog(admin, orgA)).text();
    expect(text).toContain("lead.captured");
    expect(text).not.toMatch(/customer words|203\.0\.113\.7|audit-log-test/);
  });

  it("gives older entries page by page", async () => {
    const org = await workspace(stranger);
    for (let i = 0; i < 51; i += 1) {
      await recordAuditEvent({
        workspaceId: org,
        actorId: stranger.id,
        action: "agent.update",
        resourceType: "agent",
        resourceId: `agent-${i}`,
      });
    }
    const first = await ok<AuditLogPage>(await readLog(stranger, org));
    expect(first.entries).toHaveLength(50);
    const rest = await ok<AuditLogPage>(
      await readLog(stranger, org, `?before=${first.nextBefore}`),
    );
    expect(rest.nextBefore).toBeNull();
    const ids = [...first.entries, ...rest.entries].map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(51);
  });

  it("records a member whose account Baynun support deleted", async () => {
    const org = await workspace(stranger);
    const guest = await person("deleted");
    await join(stranger, org, guest);
    await ok(
      await call("POST", "/auth/admin/remove-user", {
        cookie: staff.cookie,
        body: { userId: guest.id },
      }),
    );
    expect((await teamEvents(stranger, org)).at(-1)).toEqual([
      "team.remove",
      "staff",
      null,
      null,
    ]);
    const verified = await call("GET", `/organizations/${org}/audit/verify`, {
      cookie: stranger.cookie,
    });
    expect(await verified.json()).toMatchObject({
      verification: { valid: true },
    });
  });

  it("records the leave of a member who deletes their account", async () => {
    const org = await workspace(stranger);
    const guest = await person("gone");
    await join(stranger, org, guest);
    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteUser(guest.id);
    expect(
      await db
        .select({ id: member.id })
        .from(member)
        .where(
          and(eq(member.organizationId, org), eq(member.userId, guest.id)),
        ),
    ).toEqual([]);
    expect((await teamEvents(stranger, org)).at(-1)).toEqual([
      "team.leave",
      "person",
      null,
      null,
    ]);
    expect(
      await db
        .select({ id: invitation.id })
        .from(invitation)
        .where(eq(invitation.organizationId, org)),
    ).toHaveLength(1);
  });
});
