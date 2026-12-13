/**
 * Issue #151: an org setting "require 2FA for owners and admins" (default
 * off). When on, owners/admins without TOTP are blocked from org-scoped
 * routes; members are unaffected. Changes are audit-logged.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  auditEvent,
  invitation,
  member,
  organization,
  team,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";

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
  const email = `i151-${label}-${RUN_ID}@example.com`;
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

/** Simulates TOTP enrolment; the flag is what Better Auth sets on verify. */
const setTwoFactor = (actor: Actor, enabled: boolean) =>
  db
    .update(user)
    .set({ twoFactorEnabled: enabled })
    .where(eq(user.id, actor.id));

let owner: Actor;
let admin: Actor;
let plainMember: Actor;
let orgId: string;
const plainMemberId = generateId();

const policyPath = () => `/api/organizations/${orgId}/two-factor-policy`;
const scopedPath = () => `/api/organizations/${orgId}/time-zone`;

beforeAll(async () => {
  [owner, admin, plainMember] = await Promise.all([
    signIn("owner"),
    signIn("admin"),
    signIn("member"),
  ]);
  const res = await call(owner, "POST", "/api/auth/organization/create", {
    name: `i151-${RUN_ID}`,
    slug: `i151-${RUN_ID}`,
  });
  orgId = (await json<{ id: string }>(res, 200)).id;
  orgIds.push(orgId);
  await db.insert(member).values([
    {
      id: generateId(),
      organizationId: orgId,
      userId: admin.id,
      role: "admin",
      createdAt: new Date(),
    },
    {
      id: plainMemberId,
      organizationId: orgId,
      userId: plainMember.id,
      role: "member",
      createdAt: new Date(),
    },
  ]);
}, 60_000);

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #151: require 2FA for owners and admins", () => {
  it("is off by default; owners and admins without 2FA keep access", async () => {
    const policy = await json<{ requireTwoFactor: boolean }>(
      call(plainMember, "GET", policyPath()),
      200,
    );
    expect(policy.requireTwoFactor).toBe(false);
    await json(call(owner, "GET", scopedPath()), 200);
    await json(call(admin, "GET", scopedPath()), 200);
  });

  it("refuses enabling by an actor without 2FA, and by members", async () => {
    await json(
      call(owner, "PUT", policyPath(), { requireTwoFactor: true }),
      403,
    );
    await setTwoFactor(plainMember, true);
    await json(
      call(plainMember, "PUT", policyPath(), { requireTwoFactor: true }),
      403,
    );
    const [row] = await db
      .select({ requireTwoFactor: organization.requireTwoFactor })
      .from(organization)
      .where(eq(organization.id, orgId));
    expect(row?.requireTwoFactor).toBe(false);
  });

  it("an owner with 2FA enables it; the change is audited", async () => {
    await setTwoFactor(owner, true);
    const res = await json<{ requireTwoFactor: boolean }>(
      call(owner, "PUT", policyPath(), { requireTwoFactor: true }),
      200,
    );
    expect(res.requireTwoFactor).toBe(true);
    const events = await db
      .select({ diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.action, "workspace.two_factor_policy_updated"),
        ),
      );
    expect(events.map((e) => e.diff)).toContainEqual({
      from: false,
      to: true,
    });
  });

  it("enforced: an admin without 2FA is blocked with a clear error and link", async () => {
    const body = await json<{ code: string; message: string }>(
      call(admin, "GET", scopedPath()),
      403,
    );
    expect(body.code).toBe("error.twoFactorRequired");
    expect(body.message).toContain("/dashboard/settings/security");
    await json(call(admin, "GET", `/api/organizations/${orgId}/members`), 403);
    // The policy itself stays readable so the dashboard can explain it.
    await json(call(admin, "GET", policyPath()), 200);
  });

  it("enforced: Better Auth organization writes are blocked too", async () => {
    await json(
      call(admin, "POST", "/api/auth/organization/update", {
        organizationId: orgId,
        data: { name: `i151-renamed-${RUN_ID}` },
      }),
      403,
    );
    const [row] = await db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, orgId));
    expect(row?.name).toBe(`i151-${RUN_ID}`);

    for (const [path, body] of [
      [
        "/api/auth/organization/update-member-role",
        { organizationId: orgId, memberId: plainMemberId, role: "admin" },
      ],
      [
        "/api/auth/organization/remove-member",
        { organizationId: orgId, memberIdOrEmail: plainMemberId },
      ],
    ] as const) {
      const res = await call(admin, "POST", path, body);
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }
    const [target] = await db
      .select({ role: member.role })
      .from(member)
      .where(eq(member.id, plainMemberId));
    expect(target?.role).toBe("member");
  });

  it("enforced: Better Auth team writes are blocked too (issue #478)", async () => {
    const teamId = generateId();
    await db.insert(team).values({
      id: teamId,
      name: "Support",
      organizationId: orgId,
      createdAt: new Date(),
    });
    for (const [path, body] of [
      [
        "/api/auth/organization/create-team",
        { organizationId: orgId, name: "Sales" },
      ],
      // `update-team` names its workspace inside `data`, not at the top.
      [
        "/api/auth/organization/update-team",
        { teamId, data: { organizationId: orgId, name: "Renamed" } },
      ],
      [
        "/api/auth/organization/add-team-member",
        { organizationId: orgId, teamId, userId: plainMember.id },
      ],
      ["/api/auth/organization/remove-team", { organizationId: orgId, teamId }],
    ] as const) {
      const res = await call(admin, "POST", path, body);
      expect({ path, status: res.status }).toEqual({ path, status: 403 });
    }
    const teams = await db
      .select({ name: team.name })
      .from(team)
      .where(eq(team.organizationId, orgId));
    expect(teams).toEqual([{ name: "Support" }]);
  });

  it("enforced: an organizationId Better Auth ignores cannot steer the check (issue #478)", async () => {
    // The before-hook sees the raw body; Better Auth strips unknown keys and
    // falls back to the active workspace, so a junk id must not move the check.
    await json(
      call(admin, "POST", "/api/auth/organization/set-active", {
        organizationId: orgId,
      }),
      200,
    );
    const bogus = `bogus-${RUN_ID}`;
    const [support] = await db
      .select({ id: team.id })
      .from(team)
      .where(eq(team.organizationId, orgId));
    const teamId = support?.id ?? "";
    const invitationId = generateId();
    await db.insert(invitation).values({
      id: invitationId,
      organizationId: orgId,
      email: `i151-invitee-${RUN_ID}@example.com`,
      role: "member",
      expiresAt: new Date(Date.now() + 86_400_000),
      inviterId: owner.id,
    });

    for (const [path, body] of [
      [
        "/api/auth/organization/remove-member",
        { memberIdOrEmail: plainMemberId, data: { organizationId: bogus } },
      ],
      [
        "/api/auth/organization/update-member-role",
        {
          memberId: plainMemberId,
          role: "admin",
          data: { organizationId: bogus },
        },
      ],
      [
        "/api/auth/organization/create-team",
        { name: "Sales", data: { organizationId: bogus } },
      ],
      // `update-team` reads only `data.organizationId`, never the top level.
      [
        "/api/auth/organization/update-team",
        {
          teamId,
          organizationId: bogus,
          data: { organizationId: orgId, name: "Renamed" },
        },
      ],
      [
        "/api/auth/organization/update-team",
        { teamId, organizationId: bogus, data: { name: "Renamed" } },
      ],
      // `cancel-invitation` acts on the invitation's workspace only.
      [
        "/api/auth/organization/cancel-invitation",
        { invitationId, organizationId: bogus },
      ],
      // These POST endpoints never read the query string.
      [
        `/api/auth/organization/remove-member?organizationId=${bogus}`,
        { memberIdOrEmail: plainMemberId },
      ],
    ] as const) {
      const res = await call(admin, "POST", path, body);
      const text = await res.text();
      expect({ path, status: res.status, text }).toMatchObject({
        path,
        status: 403,
        text: expect.stringContaining("TWO_FACTOR_REQUIRED"),
      });
    }

    const [target] = await db
      .select({ role: member.role })
      .from(member)
      .where(eq(member.id, plainMemberId));
    expect(target?.role).toBe("member");
    const teams = await db
      .select({ name: team.name })
      .from(team)
      .where(eq(team.organizationId, orgId));
    expect(teams).toEqual([{ name: "Support" }]);
    const [invite] = await db
      .select({ status: invitation.status })
      .from(invitation)
      .where(eq(invitation.id, invitationId));
    expect(invite?.status).toBe("pending");
  });

  it("enforced: an owner with 2FA still updates a team", async () => {
    const [support] = await db
      .select({ id: team.id })
      .from(team)
      .where(eq(team.organizationId, orgId));
    await json(
      call(owner, "POST", "/api/auth/organization/update-team", {
        teamId: support?.id,
        data: { organizationId: orgId, name: "Support desk" },
      }),
      200,
    );
    const teams = await db
      .select({ name: team.name })
      .from(team)
      .where(eq(team.organizationId, orgId));
    expect(teams).toEqual([{ name: "Support desk" }]);
  });

  it("enforced: workspace billing routes are blocked too", async () => {
    for (const path of [
      `/api/billing/invoices?referenceId=${orgId}`,
      `/api/billing/portal?referenceId=${orgId}&redirectUrl=${encodeURIComponent(ORIGIN)}`,
      `/api/billing/summary?referenceId=${orgId}`,
    ]) {
      const body = await json<{ code: string }>(call(admin, "GET", path), 403);
      expect(body.code).toBe("error.twoFactorRequired");
    }
  });

  it("enforced: owners with 2FA and the member role are unaffected", async () => {
    await setTwoFactor(plainMember, false);
    const forOwner = await json<{ timeZone: string }>(
      call(owner, "GET", scopedPath()),
      200,
    );
    expect(forOwner.timeZone).toBe("Asia/Riyadh");
    const forMember = await json<{ timeZone: string }>(
      call(plainMember, "GET", scopedPath()),
      200,
    );
    expect(forMember.timeZone).toBe("Asia/Riyadh");
    await json(
      call(plainMember, "GET", `/api/organizations/${orgId}/members`),
      200,
    );
  });

  it("an admin who enables 2FA regains access", async () => {
    await setTwoFactor(admin, true);
    const res = await json<{ timeZone: string }>(
      call(admin, "GET", scopedPath()),
      200,
    );
    expect(res.timeZone).toBe("Asia/Riyadh");
  });

  it("turning it off lifts enforcement and is audited", async () => {
    await json(
      call(owner, "PUT", policyPath(), { requireTwoFactor: false }),
      200,
    );
    await setTwoFactor(admin, false);
    await json(call(admin, "GET", scopedPath()), 200);
    const events = await db
      .select({ diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.action, "workspace.two_factor_policy_updated"),
        ),
      );
    expect(events.map((e) => e.diff)).toContainEqual({
      from: true,
      to: false,
    });
  });
});
