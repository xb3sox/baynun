import { hc } from "hono/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createInviteToken } from "@workspace/auth/server";
import { eq, like } from "@workspace/db";
import {
  invitation,
  organization,
  user,
  waitlistEntry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { getInvitationStatus } from "../modules/auth/invitation-status";
import { createInProcessFetch, handle } from "../utils";

import type { AppRouter } from "../index";

/**
 * Issue #1126: the person an invitation was sent to learns that it no longer
 * works. Anyone else gets one and the same answer.
 */
const ORIGIN = "http://localhost:3000";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY_MS = 24 * 60 * 60 * 1000;
const ORG_ID = `invstatus-${RUN_ID}`;
const INVITER_ID = `invstatus-owner-${RUN_ID}`;

const emailFor = (label: string) => `invstatus-${label}-${RUN_ID}@example.com`;

const invite = async (
  email: string,
  overrides: Partial<typeof invitation.$inferInsert> = {},
) => {
  const id = crypto.randomUUID();
  await db.insert(invitation).values({
    id,
    organizationId: ORG_ID,
    email,
    role: "member",
    status: "pending",
    expiresAt: new Date(Date.now() + DAY_MS),
    inviterId: INVITER_ID,
    ...overrides,
  });
  return id;
};

const addUser = (email: string, emailVerified: boolean) =>
  db
    .insert(user)
    .values({ id: crypto.randomUUID(), name: "New", email, emailVerified });

const joinList = (email: string, invitedAt: Date | null) =>
  db.insert(waitlistEntry).values({
    email,
    storeUrl: "https://mystore.com",
    platform: "salla",
    locale: "ar",
    consentedAt: new Date(),
    invitedAt,
  });

const ask = async (body: Record<string, unknown>) => {
  const res = await appRouter.request(`${ORIGIN}/api/auth/invitation-status`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify(body),
  });
  return { code: res.status, text: await res.text() };
};

const statusOf = async (email: string, invitationId?: string) => {
  const { text } = await ask({
    email,
    inviteToken: createInviteToken(email),
    invitationId,
  });
  return (JSON.parse(text) as { status: string }).status;
};

beforeAll(async () => {
  await db.insert(user).values({
    id: INVITER_ID,
    name: "Owner",
    email: emailFor("owner"),
    emailVerified: true,
  });
  await db.insert(organization).values({
    id: ORG_ID,
    name: "Invitation status",
    slug: ORG_ID,
    createdAt: new Date(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  const pattern = `%-${RUN_ID}@example.com`;
  await db.delete(organization).where(eq(organization.id, ORG_ID));
  await db.delete(user).where(like(user.email, pattern));
  await db.delete(waitlistEntry).where(like(waitlistEntry.email, pattern));
});

describe("the invited person", () => {
  it.each([
    ["open", {}],
    ["expired", { expiresAt: new Date(Date.now() - 1000) }],
    ["canceled", { status: "canceled" }],
    ["used", { status: "accepted" }],
    ["closed", { status: "rejected" }],
  ])("learns that a team invitation is %s", async (status, overrides) => {
    const email = emailFor(`team-${status}`);
    const id = await invite(email.toUpperCase(), overrides);
    expect(await statusOf(email, id)).toBe(status);
  });

  it("learns of their account only once its email is confirmed", async () => {
    const confirmed = emailFor("confirmed");
    const waiting = emailFor("waiting");
    await addUser(confirmed, true);
    await addUser(waiting, false);
    await joinList(confirmed, new Date());

    expect(await statusOf(confirmed, await invite(confirmed))).toBe("account");
    expect(await statusOf(confirmed)).toBe("account");
    // Signing up again sends this one a new confirmation link.
    expect(await statusOf(waiting, await invite(waiting))).toBe("open");
  });

  it("learns how a beta invitation stands", async () => {
    const invited = emailFor("beta");
    const listed = emailFor("beta-listed");
    await joinList(invited, new Date());
    await joinList(listed, null);

    expect(await statusOf(invited)).toBe("open");
    expect(await statusOf(listed)).toBe("closed");
    expect(await statusOf(emailFor("beta-gone"))).toBe("closed");

    const monthAgo = new Date(Date.now() - 31 * DAY_MS);
    expect(
      await getInvitationStatus({
        email: invited,
        inviteToken: createInviteToken(invited, monthAgo),
      }),
    ).toBe("expired");
  });
});

describe("the page", () => {
  it("gets the answer with the headers of a link opened from an email", async () => {
    const email = emailFor("page");
    const invitationId = await invite(email);
    // As apps/web/src/lib/api/server.ts asks.
    const { api } = hc<AppRouter>(ORIGIN, {
      fetch: createInProcessFetch(appRouter),
      headers: {
        accept: "text/html",
        cookie: "locale=ar",
        host: "localhost:3000",
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
        "x-client-platform": "web-server",
      },
    });
    expect(
      await handle(api.auth["invitation-status"].$post)({
        json: { email, inviteToken: createInviteToken(email), invitationId },
      }),
    ).toEqual({ status: "open" });
  });
});

describe("a stranger", () => {
  it("gets one answer, with no lookup behind it", async () => {
    const invited = emailFor("target");
    const member = emailFor("target-member");
    await addUser(member, true);
    const open = await invite(invited);
    const canceled = await invite(invited, { status: "canceled" });
    const signed = createInviteToken(invited);
    const [expiry = "", signature = ""] = signed.split(".");

    const select = vi.spyOn(db, "select");
    const bodies = [
      ["junk token", { email: invited, inviteToken: "token" }],
      ["empty token", { email: invited, inviteToken: "" }],
      ["no number", { email: invited, inviteToken: `NaN.${signature}` }],
      ["huge number", { email: invited, inviteToken: `9e15.${signature}` }],
      [
        "later expiry",
        { email: invited, inviteToken: `${Number(expiry) + 1}.${signature}` },
      ],
      ["more after it", { email: invited, inviteToken: `${signed}.x` }],
      [
        "another person's token",
        { email: invited, inviteToken: createInviteToken(emailFor("me")) },
      ],
      ["an account", { email: member, inviteToken: "token" }],
      ["nobody", { email: emailFor("nobody"), inviteToken: "token" }],
    ] as const;
    const answers = [];
    for (const [, body] of bodies) {
      for (const invitationId of [open, canceled, "missing", undefined]) {
        await getInvitationStatus({ ...body, invitationId });
        expect(select).not.toHaveBeenCalled();
      }
    }
    select.mockRestore();
    for (const [, body] of bodies) {
      for (const invitationId of [open, canceled, "missing", undefined]) {
        answers.push(await ask({ ...body, invitationId }));
      }
    }
    expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(
      new Set([JSON.stringify({ code: 200, text: '{"status":"unknown"}' })]),
    );
  });

  it("with an invitation of their own learns nothing of another one", async () => {
    const mine = emailFor("mine");
    const other = emailFor("other");
    const ids = [
      await invite(other),
      await invite(other, { status: "canceled" }),
      await invite(other, { status: "accepted" }),
      "missing",
    ];
    for (const id of ids) expect(await statusOf(mine, id)).toBe("closed");
  });
});
