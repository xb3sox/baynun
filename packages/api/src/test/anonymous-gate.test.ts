import { Hono } from "hono";
import { afterAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import { organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { enforceVerifiedUser } from "../middleware";
import { onError } from "../utils/on-error";

import type { User } from "@workspace/auth";

vi.mock("@workspace/billing-web/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/billing-web/server")>()),
  checkout: vi.fn<() => Promise<{ url: string }>>(() =>
    Promise.resolve({ url: "https://pay.test/checkout" }),
  ),
  getBillingPortal: vi.fn<() => Promise<{ url: string }>>(() =>
    Promise.resolve({ url: "https://pay.test/portal" }),
  ),
}));

// Paid checkout ships off; this suite tests the auth gates in front of it.
vi.mock("@workspace/billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/billing")>()),
  PAID_CHECKOUT_ENABLED: true,
}));

const ORG_CREATE_DENIED = "organization:error.cannotCreateNew";

const expectForbidden = async (res: Response, code = "error.forbidden") => {
  expect(res.status).toBe(403);
  expect(((await res.json()) as { code: string }).code).toBe(code);
};

const appFor = (user: Partial<User>) =>
  new Hono<{ Variables: { user: User } }>()
    .use(async (c, next) => {
      c.set("user", user as User);
      await next();
    })
    .use(enforceVerifiedUser)
    .get("/", (c) => c.text("ok"))
    .onError((e) => onError(e));

describe("anonymous / unverified gate", () => {
  it("does not expose anonymous sign-in by default", async () => {
    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/anonymous", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(404);
  });

  it("blocks anonymous users", async () => {
    const res = await appFor({
      isAnonymous: true,
      emailVerified: true,
    }).request("/");
    expect(res.status).toBe(403);
    await expectForbidden(res);
  });

  it("blocks unverified-email users", async () => {
    const res = await appFor({
      isAnonymous: false,
      emailVerified: false,
    }).request("/");
    expect(res.status).toBe(403);
    await expectForbidden(res);
  });

  it("allows verified users", async () => {
    const res = await appFor({
      isAnonymous: false,
      emailVerified: true,
    }).request("/");
    expect(res.status).toBe(200);
  });
});

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgSlugs: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(
  label: string,
  flags: { isAnonymous: boolean; emailVerified?: boolean },
): Promise<Actor> {
  const email = `anon-gate-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true, isAnonymous: flags.isAnonymous })
    .where(eq(user.id, signUp.user.id));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  // Sign-in requires a verified email; flip it afterwards and drop the cookie
  // cache so the gate reads the DB row.
  if (flags.emailVerified === false) {
    await db
      .update(user)
      .set({ emailVerified: false })
      .where(eq(user.id, signUp.user.id));
  }
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

const call = (
  actor: Actor,
  path: string,
  init: { method?: string; body?: unknown } = {},
) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method: init.method ?? "POST",
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: init.method === "GET" ? undefined : JSON.stringify(init.body ?? {}),
  });

const createOrg = (actor: Actor, slug: string) => {
  orgSlugs.push(slug);
  return call(actor, "/api/auth/organization/create", {
    body: { name: slug, slug },
  });
};

const avatarBody = { contentType: "image/png", contentLength: 1000 };
const redirect = {
  success: "http://localhost:3000/a",
  cancel: "http://localhost:3000/b",
};

/** Org created by a verified user, with the given actors added as owners. */
async function orgWithOwners(label: string, members: Actor[]) {
  const owner = await signIn(`${label}-owner`, { isAnonymous: false });
  const created = await createOrg(owner, `ag-${label}-${RUN_ID}`);
  const orgId = ((await created.json()) as { id: string }).id;
  for (const member of members) {
    await auth.api.addMember({
      body: { userId: member.id, organizationId: orgId, role: "owner" },
    });
  }
  return orgId;
}

describe("anonymous gate (integration, plugin off)", () => {
  afterAll(async () => {
    if (orgSlugs.length) {
      await db.delete(organization).where(inArray(organization.slug, orgSlugs));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("anonymous and unverified accounts cannot create orgs", async () => {
    const anon = await signIn("c-anon", { isAnonymous: true });
    const unverified = await signIn("c-unv", {
      isAnonymous: false,
      emailVerified: false,
    });
    for (const actor of [anon, unverified]) {
      await expectForbidden(
        await createOrg(actor, `bad-${actor.id}`),
        ORG_CREATE_DENIED,
      );
    }
    const verified = await signIn("c-ver", { isAnonymous: false });
    expect((await createOrg(verified, `ok-${RUN_ID}`)).status).toBe(200);
  }, 30_000);

  it("anonymous/unverified owners keep reads but cannot spend", async () => {
    const anon = await signIn("m-anon", { isAnonymous: true });
    const unverified = await signIn("m-unv", {
      isAnonymous: false,
      emailVerified: false,
    });
    const verified = await signIn("m-ver", { isAnonymous: false });
    const orgId = await orgWithOwners("m", [anon, unverified, verified]);
    const agentsPath = `/api/organizations/${orgId}/agents`;
    const spendPaths = [
      agentsPath,
      `${agentsPath}/y/sources/upload-url`,
      `${agentsPath}/y/chat/stream`,
      "/api/ai/chat",
    ];

    for (const actor of [anon, unverified, verified]) {
      const read = await call(actor, agentsPath, { method: "GET" });
      expect(read.status).toBe(200);
    }
    for (const actor of [anon, unverified]) {
      for (const path of spendPaths) {
        await expectForbidden(await call(actor, path));
      }
    }
    // The same request from a verified owner passes the gate and fails body
    // validation instead, so the gate is the only reason for the 403s above.
    expect((await call(verified, agentsPath)).status).toBe(422);
  }, 60_000);

  it("checkout, portal and avatar/logo uploads are gated", async () => {
    const anon = await signIn("b-anon", { isAnonymous: true });
    const unverified = await signIn("b-unv", {
      isAnonymous: false,
      emailVerified: false,
    });
    const verified = await signIn("b-ver", { isAnonymous: false });
    const orgId = await orgWithOwners("b", [anon, unverified, verified]);
    const portalPath = (actor: Actor) =>
      `/api/billing/portal?redirectUrl=${encodeURIComponent(redirect.success)}&referenceId=${actor.id}`;
    const checkoutBody = (actor: Actor) => ({
      variant: { id: "v" },
      shownTotal: 0,
      referenceId: actor.id,
      redirect,
    });
    const logoPath = `/api/organizations/${orgId}/logo`;

    for (const actor of [anon, unverified]) {
      await expectForbidden(
        await call(actor, "/api/billing/checkout", {
          body: checkoutBody(actor),
        }),
      );
      await expectForbidden(
        await call(actor, portalPath(actor), { method: "GET" }),
      );
      await expectForbidden(
        await call(actor, "/api/user/avatar", { body: avatarBody }),
      );
      await expectForbidden(await call(actor, logoPath, { body: avatarBody }));
    }

    const checkout = await call(verified, "/api/billing/checkout", {
      body: checkoutBody(verified),
    });
    expect(checkout.status).toBe(200);
    expect(await checkout.json()).toEqual({ url: "https://pay.test/checkout" });

    const portal = await call(verified, portalPath(verified), {
      method: "GET",
    });
    expect(portal.status).toBe(200);
    expect(await portal.json()).toEqual({ url: "https://pay.test/portal" });

    for (const path of ["/api/user/avatar", logoPath]) {
      const res = await call(verified, path, { body: avatarBody });
      expect(res.status).toBe(200);
      expect(await res.json()).toHaveProperty("uploadUrl");
    }
  }, 60_000);
});
