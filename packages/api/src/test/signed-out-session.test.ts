/**
 * A session that was signed out changes and exports nothing, also while its
 * short-lived cookie copy is still good for ordinary reads.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq } from "@workspace/db";
import { member, organization, session, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendEmail: async () => undefined,
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN = crypto.randomUUID().slice(0, 8);
const ORG = `signed-out-${RUN}`;
const ORG_PATH = `/organizations/${ORG}`;
const email = `signed-out-${RUN}@example.com`;
let userId = "";

const call = (method: string, path: string, cookie: string, body?: unknown) =>
  appRouter.request(`${ORIGIN}/api${path}`, {
    method,
    headers: { origin: ORIGIN, "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const signIn = async () => {
  const res = await call("POST", "/auth/sign-in/email", "", {
    email,
    password: PASSWORD,
  });
  expect(res.status).toBe(200);
  const cookie = res.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  expect(cookie).toContain("session_data");
  return cookie;
};

/** Signed in, then signed out from another device. */
const signedOut = async () => {
  const cookie = await signIn();
  await db.delete(session).where(eq(session.userId, userId));
  return cookie;
};

beforeAll(async () => {
  await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: "Signed out" },
  });
  const [row] = await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.email, email))
    .returning({ id: user.id });
  userId = row!.id;
  await db
    .insert(organization)
    .values({ id: ORG, name: "Before", slug: ORG, createdAt: new Date() });
  await db.insert(member).values({
    id: `${ORG}-owner`,
    organizationId: ORG,
    userId,
    role: "owner",
    createdAt: new Date(),
  });
});

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ORG));
  await db.delete(user).where(eq(user.id, userId));
});

describe("a session that was signed out", () => {
  it("still answers ordinary reads from its cookie copy", async () => {
    const cookie = await signedOut();
    const res = await call("GET", `${ORG_PATH}/two-factor-policy`, cookie);
    expect(res.status).toBe(200);
  });

  it.each([
    ["PUT", `${ORG_PATH}/time-zone`, { timeZone: "Europe/Paris" }],
    ["POST", `${ORG_PATH}/api-keys`, { name: "x", scopes: [] }],
    ["DELETE", `${ORG_PATH}/logo?path=x`, undefined],
    ["POST", `${ORG_PATH}/privacy/export`, undefined],
    ["GET", `${ORG_PATH}/contacts/export`, undefined],
    ["GET", `${ORG_PATH}/overview/export`, undefined],
    ["GET", `${ORG_PATH}/overview/performance/export`, undefined],
    ["GET", `${ORG_PATH}/inbox/conversations/x/export`, undefined],
    ["GET", `${ORG_PATH}/api-keys`, undefined],
    ["GET", `${ORG_PATH}/secrets`, undefined],
    ["GET", `${ORG_PATH}/webhooks`, undefined],
    ["GET", `${ORG_PATH}/widget-identity`, undefined],
    // The way back from a sign-in elsewhere stores a connection.
    ["GET", "/integrations/shopify/callback", undefined],
    ["GET", "/channels/meta/oauth/callback", undefined],
  ])("is refused: %s %s", async (method, path, body) => {
    const cookie = await signedOut();
    expect((await call(method, path, cookie, body)).status).toBe(401);
  });

  it("is refused on the sign-in service's own changes", async () => {
    const cookie = await signedOut();
    const rename = await call("POST", "/auth/organization/update", cookie, {
      organizationId: ORG,
      data: { name: "After" },
    });
    const create = await call("POST", "/auth/organization/create", cookie, {
      name: "New",
      slug: `${ORG}-new`,
    });
    const invite = await call(
      "POST",
      "/auth/organization/invite-member",
      cookie,
      { organizationId: ORG, email: `x-${RUN}@example.com`, role: "member" },
    );
    expect([rename.status, create.status, invite.status]).toEqual([
      401, 401, 401,
    ]);
    const [row] = await db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, ORG));
    expect(row?.name).toBe("Before");
  });

  it("does not stop a signed-in person", async () => {
    const cookie = await signIn();
    const rename = await call("POST", "/auth/organization/update", cookie, {
      organizationId: ORG,
      data: { name: "Before" },
    });
    const zone = await call("PUT", `${ORG_PATH}/time-zone`, cookie, {
      timeZone: "Asia/Riyadh",
    });
    const keys = await call("GET", `${ORG_PATH}/api-keys`, cookie);
    expect([rename.status, zone.status, keys.status]).toEqual([200, 200, 200]);
  });
});
