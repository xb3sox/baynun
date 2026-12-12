/**
 * Issue #564: signup saves the "How did you hear about us?" answer, the
 * partner code and the first visit's UTM values, links them to the user's
 * first workspace, and the KPI funnel splits by them.
 */
import { afterAll, describe, expect, it } from "vitest";

import { ATTRIBUTION_COOKIE, encodeFirstTouch } from "@workspace/auth";
import { auth, eraseUserSignupAttribution } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import { organization, signupAttribution, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { getFunnel } from "../modules/admin/funnel/queries";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

const signUp = async (
  label: string,
  body: Record<string, unknown>,
  cookie?: string,
) => {
  const email = `i564-${label}-${RUN_ID}@example.com`;
  const response = await appRouter.request(`${ORIGIN}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify({ email, password: PASSWORD, name: label, ...body }),
  });
  expect(response.status).toBe(200);
  const [created] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email));
  if (!created) throw new Error("Signup did not create the user");
  createdUserIds.push(created.id);
  return created.id;
};

const createWorkspace = async (userId: string, label: string) => {
  const org = await auth.api.createOrganization({
    body: {
      name: `I564 ${label} ${RUN_ID}`,
      slug: `i564-${label}-${RUN_ID}`,
      userId,
    },
  });
  if (!org) throw new Error("Failed to create test organization");
  createdOrgIds.push(org.id);
  return org.id;
};

const sourceOf = async (userId: string) => {
  const [row] = await db
    .select()
    .from(signupAttribution)
    .where(eq(signupAttribution.userId, userId));
  return row;
};

// As the browser sends it: the value URL-encoded by the cookie layer.
const firstTouchCookie = `${ATTRIBUTION_COOKIE}=${encodeURIComponent(
  encodeFirstTouch({
    partnerCode: `p${RUN_ID}`,
    utmSource: `s${RUN_ID}`,
    utmCampaign: "launch",
  }),
)}`;

afterAll(async () => {
  if (createdOrgIds.length > 0) {
    await db
      .delete(organization)
      .where(inArray(organization.id, createdOrgIds));
  }
  if (createdUserIds.length > 0) {
    await db
      .delete(signupAttribution)
      .where(inArray(signupAttribution.userId, createdUserIds));
    await db.delete(user).where(inArray(user.id, createdUserIds));
  }
}, 30_000);

describe("Issue #564: signup source", () => {
  it("saves the answer, partner code and UTM values, then links the first workspace", async () => {
    const userId = await signUp(
      "full",
      { heardFrom: "other", heardFromOther: "  A podcast  " },
      firstTouchCookie,
    );

    expect(await sourceOf(userId)).toMatchObject({
      heardFrom: "other",
      heardFromOther: "A podcast",
      partnerCode: `p${RUN_ID}`,
      utmSource: `s${RUN_ID}`,
      utmCampaign: "launch",
      organizationId: null,
    });

    const first = await createWorkspace(userId, "first");
    await createWorkspace(userId, "second");

    expect((await sourceOf(userId))?.organizationId).toBe(first);
  });

  it("drops the Other text unless the answer is Other, and invalid values", async () => {
    const userId = await signUp(
      "answer",
      { heardFrom: "tiktok", heardFromOther: "ignored" },
      `${ATTRIBUTION_COOKIE}=not-json`,
    );

    expect(await sourceOf(userId)).toMatchObject({
      heardFrom: "tiktok",
      heardFromOther: null,
      partnerCode: null,
      utmSource: null,
      utmCampaign: null,
    });

    const invalid = await signUp("invalid", { heardFrom: "billboard" });
    expect(await sourceOf(invalid)).toBeUndefined();
  });

  it("clears the first-visit cookie once a signup used it", async () => {
    const email = `i564-clear-${RUN_ID}@example.com`;
    const response = await appRouter.request(
      `${ORIGIN}/api/auth/sign-up/email`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: firstTouchCookie,
        },
        body: JSON.stringify({ email, password: PASSWORD, name: "clear" }),
      },
    );
    const [created] = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email));
    if (created) createdUserIds.push(created.id);

    const cleared = response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith(`${ATTRIBUTION_COOKIE}=`));
    expect(cleared).toMatch(/Max-Age=0/i);
  });

  it("erases the Other text when its user is deleted, keeping the workspace's source", async () => {
    const userId = await signUp(
      "erase",
      { heardFrom: "other", heardFromOther: "my friend at an agency" },
      firstTouchCookie,
    );
    const workspace = await createWorkspace(userId, "erase");

    await eraseUserSignupAttribution(userId);

    const [row] = await db
      .select()
      .from(signupAttribution)
      .where(eq(signupAttribution.organizationId, workspace));
    expect(row).toMatchObject({
      heardFrom: "other",
      heardFromOther: null,
      partnerCode: `p${RUN_ID}`,
    });
  });

  it("splits the KPI funnel by source and partner code", async () => {
    const userId = await signUp(
      "split",
      { heardFrom: "snapchat" },
      firstTouchCookie,
    );
    await createWorkspace(userId, "split");

    const { split } = await getFunnel({ days: 1 });

    // Every workspace this run linked carries the run's partner and UTM.
    const linked = await db
      .select({ id: signupAttribution.id })
      .from(signupAttribution)
      .where(inArray(signupAttribution.organizationId, createdOrgIds));
    expect(linked.length).toBeGreaterThanOrEqual(2);

    const partner = split.byPartner.find((row) => row.key === `p${RUN_ID}`);
    expect(partner?.workspaces).toBe(linked.length);
    const utm = split.byUtmSource.find((row) => row.key === `s${RUN_ID}`);
    expect(utm?.workspaces).toBe(linked.length);
    const snapchat = split.bySource.find((row) => row.key === "snapchat");
    expect(snapchat?.workspaces).toBeGreaterThanOrEqual(1);
    expect(snapchat).toMatchObject({
      live: expect.any(Number),
      activatedWithin24h: expect.any(Number),
      paying: expect.any(Number),
    });
  });
});
