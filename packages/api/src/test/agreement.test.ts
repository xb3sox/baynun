/**
 * Issue #1031: no workspace is created before its creator accepts the current
 * agreement; who, when and which version are stored; a new version asks again.
 */
import { readFileSync } from "node:fs";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  agreementAcceptance,
  demoBot,
  organization,
  session,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { DEMO_WORKSPACE_ID } from "../modules/demo/config";
import {
  claimDemoBotForUser,
  ensureDemoWorkspace,
} from "../modules/demo/service";

const agreement = vi.hoisted(() => ({
  current: null as { version: string; slug: string } | null,
}));

vi.mock("@workspace/shared/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/shared/constants")>()),
  get CURRENT_AGREEMENT() {
    return agreement.current;
  },
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const EMAIL = `i1031-${RUN_ID}@example.com`;
let userId = "";
let cookie = "";

const request = (method: string, path: string, body?: unknown) =>
  Promise.resolve(
    appRouter.request(`${ORIGIN}${path}`, {
      method,
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const accept = (version: string) =>
  request("POST", "/api/user/agreement", { version });

const createWorkspace = (slug: string) =>
  request("POST", "/api/auth/organization/create", {
    name: "Store",
    slug: `${slug}-${RUN_ID}`,
  });

const workspaces = () =>
  db
    .select({ id: organization.id })
    .from(organization)
    .where(
      inArray(
        organization.slug,
        ["off", "first", "second"].map((slug) => `${slug}-${RUN_ID}`),
      ),
    );

const acceptances = () =>
  db
    .select()
    .from(agreementAcceptance)
    .where(eq(agreementAcceptance.userId, userId))
    .orderBy(agreementAcceptance.version);

beforeAll(async () => {
  const signUp = await auth.api.signUpEmail({
    body: { email: EMAIL, password: PASSWORD, name: "Owner" },
  });
  userId = signUp.user.id;
  await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
  const signIn = await request("POST", "/api/auth/sign-in/email", {
    email: EMAIL,
    password: PASSWORD,
  });
  cookie = signIn.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
});

beforeEach(async () => {
  agreement.current = { version: "v1", slug: "beta-agreement" };
  await db
    .delete(agreementAcceptance)
    .where(eq(agreementAcceptance.userId, userId));
  const rows = await workspaces();
  await db.delete(organization).where(
    inArray(
      organization.id,
      rows.map(({ id }) => id),
    ),
  );
});

afterAll(async () => {
  const rows = await workspaces();
  await db.delete(organization).where(
    inArray(
      organization.id,
      rows.map(({ id }) => id),
    ),
  );
  await db.delete(user).where(eq(user.id, userId));
});

describe("agreement before a workspace (#1031)", () => {
  it("asks nothing while there is no agreement", async () => {
    agreement.current = null;

    expect((await createWorkspace("off")).status).toBe(200);
    expect((await accept("v1")).status).toBe(409);
    await expect(acceptances()).resolves.toEqual([]);
  });

  it("refuses the workspace until the current version is accepted", async () => {
    const refused = await createWorkspace("first");

    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({
      code: "organization:error.agreementNotAccepted",
    });
    await expect(workspaces()).resolves.toEqual([]);

    const before = Date.now();
    expect((await accept("v1")).status).toBe(200);
    expect((await createWorkspace("first")).status).toBe(200);
    await expect(workspaces()).resolves.toHaveLength(1);

    const [row, ...others] = await acceptances();
    expect(others).toEqual([]);
    expect(row).toMatchObject({ userId, version: "v1" });
    expect(Math.abs((row?.acceptedAt.getTime() ?? 0) - before)).toBeLessThan(
      60_000,
    );
  });

  it("asks again for a new version and keeps the old acceptance", async () => {
    await accept("v1");
    agreement.current = { version: "v2", slug: "beta-agreement" };

    const status = await request("GET", "/api/user/agreement");
    await expect(status.json()).resolves.toEqual({ accepted: false });
    expect((await createWorkspace("second")).status).toBe(403);

    expect((await accept("v2")).status).toBe(200);
    const after = await request("GET", "/api/user/agreement");
    await expect(after.json()).resolves.toEqual({ accepted: true });
    expect((await createWorkspace("second")).status).toBe(200);
    expect((await acceptances()).map(({ version }) => version)).toEqual([
      "v1",
      "v2",
    ]);
  });

  it("refuses a version that is not the current one", async () => {
    expect((await accept("v0")).status).toBe(409);
    await expect(acceptances()).resolves.toEqual([]);
  });

  it("keeps the first acceptance when it is sent twice", async () => {
    await accept("v1");
    const [first] = await acceptances();
    expect((await accept("v1")).status).toBe(200);
    await expect(acceptances()).resolves.toEqual([first]);
  });

  it("refuses support staff signed in as the customer", async () => {
    await db
      .update(session)
      .set({ impersonatedBy: "admin-1" })
      .where(eq(session.userId, userId));
    try {
      expect((await accept("v1")).status).toBe(403);
      await expect(acceptances()).resolves.toEqual([]);
    } finally {
      await db
        .update(session)
        .set({ impersonatedBy: null })
        .where(eq(session.userId, userId));
    }
  });

  it("also covers a workspace made by claiming a demo", async () => {
    await ensureDemoWorkspace();
    const [demoAgent] = await db
      .insert(agent)
      .values({
        workspaceId: DEMO_WORKSPACE_ID,
        name: "Demo",
        slug: `demo-${RUN_ID}`,
      })
      .returning({ id: agent.id });
    const agentId = demoAgent?.id ?? "";
    const token = `token-${RUN_ID}`;
    await db.insert(demoBot).values({
      token,
      claimTokenHash: "unused",
      invitedEmail: EMAIL,
      agentId,
      storeUrl: "https://store.test",
      domain: `${RUN_ID}.test`,
      origin: "sales",
      locale: "ar",
      expiresAt: new Date(Date.now() + 60_000),
    });
    const claim = () =>
      claimDemoBotForUser({
        token,
        userId,
        workspaceId: null,
        headers: new Headers({ cookie, origin: ORIGIN }),
      });
    let workspaceId: string | undefined;
    try {
      await expect(claim()).rejects.toMatchObject({
        code: "demo.agreement_required",
      });
      await accept("v1");
      ({ workspaceId } = await claim());
      expect(workspaceId).toBeTruthy();
    } finally {
      await db.delete(demoBot).where(eq(demoBot.token, token));
      await db.delete(agent).where(eq(agent.id, agentId));
      if (workspaceId) {
        await db.delete(organization).where(eq(organization.id, workspaceId));
      }
    }
  });

  it("refuses a visitor who is not signed in", async () => {
    const response = await appRouter.request(`${ORIGIN}/api/user/agreement`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ version: "v1" }),
    });
    expect(response.status).toBe(401);
  });
});

// #118: the agreement promises the number new workspaces really start with.
it.each([
  ["en", (days: number) => `is deleted **${days} days** after`],
  ["ar", (days: number) => `تُحذف المحادثة بعد **${days} يومًا**`],
])("names the default retention in the agreement (%s)", (locale, sentence) => {
  const text = readFileSync(
    new URL(
      `../../../cms/src/collections/legal/content/beta-agreement/${locale}.mdx`,
      import.meta.url,
    ),
    "utf8",
  );
  const days = organization.conversationRetentionDays.default;
  expect(days).toEqual(expect.any(Number));
  expect(text).toContain(sentence(Number(days)));
});
