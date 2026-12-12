/**
 * Issue #669: one free trial per store. A Salla/Zid store or WhatsApp number
 * that already redeemed a trial ends the running trial of any other
 * workspace that connects it, so a new email does not get a second trial
 * for the same store. The Salla and Zid OAuth connects are covered in
 * `salla-catalog-sync.test.ts` and `zid-integration.test.ts`, Meta Pages
 * (#686) in `meta-channel.test.ts`. Meta's Graph API is a fake behind the
 * safe HTTP client (never the network); Shopify is never called.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  organization,
  shopifyConnection,
  storeIdentity,
  trialRedemption,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import type { TrialIdentity } from "../modules/billing/trial-identity";
import type { SafeHttpDeps } from "../modules/core/safe-http";

const { graph } = vi.hoisted(() => ({
  graph: {
    /** Numbers each access token controls: phone number id → display. */
    tokens: new Map<string, Map<string, string>>(),
    requests: [] as { url: string; method: string }[],
  },
}));

vi.mock("../modules/core/safe-http", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/core/safe-http")>();
  return {
    ...actual,
    safeHttpRequest: async (
      input: { url: string; method: string; headers?: Record<string, string> },
      _deps?: SafeHttpDeps,
    ) => {
      graph.requests.push({ url: input.url, method: input.method });
      const url = new URL(input.url);
      const answer = (status: number, body: unknown) => ({
        url: input.url,
        status,
        headers: { "content-type": "application/json" },
        bodyBuffer: Buffer.from(JSON.stringify(body)),
        pinnedAddress: "157.240.0.35",
      });
      const id = url.pathname.split("/")[2] ?? "";
      const token = (input.headers?.authorization ?? "").replace(
        /^Bearer /,
        "",
      );
      const display = graph.tokens.get(token)?.get(id);
      if (
        url.host !== "graph.facebook.com" ||
        input.method !== "GET" ||
        url.searchParams.get("fields") !== "display_phone_number" ||
        display === undefined
      ) {
        return answer(401, { error: { code: 190, message: "Invalid" } });
      }
      return answer(200, { display_phone_number: display, id });
    },
  };
});

const { appRouter } = await import("../index");
const { claimTrialIdentity, hashTrialIdentity } =
  await import("../modules/billing/trial-identity");
const { toE164 } = await import("../modules/whatsapp/graph-provider");
const { connectShopifyShop } =
  await import("../modules/integrations/shopify/connection");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY_MS = 24 * 3600 * 1000;
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

/** A Meta-style numeric id no earlier run used. */
const freshId = () =>
  `${Date.now()}${Math.floor(Math.random() * 1_000_000)
    .toString()
    .padStart(6, "0")}`;

async function signIn(label: string): Promise<Actor> {
  const email = `trial-key-${label}-${RUN_ID}@example.com`;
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

const call = (actor: Actor, method: string, path: string, body?: unknown) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** A new email's workspace: Better Auth starts its 14-day trial. */
async function trialWorkspace(label: string) {
  const owner = await signIn(label);
  const res = await call(owner, "POST", "/api/auth/organization/create", {
    name: `Trial ${label}`,
    slug: `trial-key-${label}-${RUN_ID}`,
  });
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  const [row] = await db
    .insert(agent)
    .values({ workspaceId: id, name: `Agent ${label}`, slug: `a-${label}` })
    .returning({ id: agent.id });
  return { owner, orgId: id, agentId: row!.id };
}

/** A workspace with no trial (e.g. one from before trials existed). */
async function plainWorkspace(label: string) {
  const id = `trial-key-${label}-${RUN_ID}`;
  orgIds.push(id);
  await db
    .insert(organization)
    .values({ id, name: label, slug: id, createdAt: new Date() });
  return id;
}

const trialOf = async (workspaceId: string) =>
  (
    await db
      .select({ trialEndsAt: organization.trialEndsAt })
      .from(organization)
      .where(eq(organization.id, workspaceId))
  )[0]?.trialEndsAt ?? null;

const isTrialRunning = async (workspaceId: string) =>
  ((await trialOf(workspaceId))?.getTime() ?? 0) > Date.now();

const claim = (workspaceId: string, kind: TrialIdentity["kind"], id: string) =>
  db.transaction((tx) => claimTrialIdentity(tx, workspaceId, { kind, id }));

afterAll(async () => {
  if (orgIds.length) {
    await db
      .delete(trialRedemption)
      .where(inArray(trialRedemption.workspaceId, orgIds));
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) {
    await db.delete(user).where(inArray(user.id, userIds));
  }
});

describe("claimTrialIdentity", () => {
  it("ends a new email's trial on a store another trial redeemed", async () => {
    const store = freshId();
    const first = await trialWorkspace("c1");
    const second = await trialWorkspace("c2");
    const firstTrial = await trialOf(first.orgId);
    expect(firstTrial!.getTime()).toBeGreaterThan(Date.now() + 13 * DAY_MS);

    expect(await claim(first.orgId, "salla", store)).toBe(false);
    // Reconnecting the store that redeemed it keeps the trial.
    expect(await claim(first.orgId, "salla", store)).toBe(false);
    expect(await trialOf(first.orgId)).toEqual(firstTrial);

    expect(await claim(second.orgId, "salla", store)).toBe(true);
    expect(await isTrialRunning(second.orgId)).toBe(false);
    expect(await isTrialRunning(first.orgId)).toBe(true);
  });

  it("still refuses the store after the redeeming workspace is deleted", async () => {
    const store = freshId();
    const first = await trialWorkspace("d1");
    expect(await claim(first.orgId, "zid", store)).toBe(false);
    await db.delete(organization).where(eq(organization.id, first.orgId));

    const next = await trialWorkspace("d2");
    expect(await claim(next.orgId, "zid", store)).toBe(true);
    expect(await isTrialRunning(next.orgId)).toBe(false);
  });

  it("keys each kind apart, and a workspace without a trial redeems nothing", async () => {
    const id = freshId();
    const noTrial = await plainWorkspace("n1");
    expect(await claim(noTrial, "salla", id)).toBe(false);
    expect(await trialOf(noTrial)).toBeNull();

    const ws = await trialWorkspace("k1");
    expect(await claim(ws.orgId, "salla", id)).toBe(false);
    const other = await trialWorkspace("k2");
    // The same id as a Zid store or a WhatsApp number is another store.
    expect(await claim(other.orgId, "zid", id)).toBe(false);
    expect(await claim(other.orgId, "whatsapp", id)).toBe(false);
    expect(await isTrialRunning(ws.orgId)).toBe(true);
    expect(await isTrialRunning(other.orgId)).toBe(true);
  });

  it("records each proven store identity for Founding-50, trial or not (#689)", async () => {
    const id = freshId();
    const noTrial = await plainWorkspace("f1");
    await claim(noTrial, "salla", id);
    await claim(noTrial, "salla", id);
    const rows = await db
      .select()
      .from(storeIdentity)
      .where(eq(storeIdentity.workspaceId, noTrial));
    // One row, the same keyed HMAC as the trial key, never the raw id.
    expect(rows).toHaveLength(1);
    expect(rows[0]!.identityHash).toBe(
      hashTrialIdentity({ kind: "salla", id }),
    );
    expect(rows[0]!.identityHash).not.toContain(id);

    // A Shopify shop proves a store; a Page or Instagram account does not.
    const shop = `${freshId()}.myshopify.com`;
    await claim(noTrial, "shopify", shop);
    await claim(noTrial, "meta_page", freshId());
    await claim(noTrial, "meta_instagram", freshId());
    const kept = await db
      .select({ hash: storeIdentity.identityHash })
      .from(storeIdentity)
      .where(eq(storeIdentity.workspaceId, noTrial));
    expect(kept.map((row) => row.hash).sort()).toEqual(
      [
        hashTrialIdentity({ kind: "salla", id }),
        hashTrialIdentity({ kind: "shopify", id: shop }),
      ].sort(),
    );
  });

  it("only records a store connected after the trial ended", async () => {
    const store = freshId();
    const ended = await trialWorkspace("e1");
    const endedAt = new Date(Date.now() - DAY_MS);
    await db
      .update(organization)
      .set({ trialEndsAt: endedAt })
      .where(eq(organization.id, ended.orgId));
    expect(await claim(ended.orgId, "salla", store)).toBe(false);
    expect(await trialOf(ended.orgId)).toEqual(endedAt);

    const next = await trialWorkspace("e2");
    expect(await claim(next.orgId, "salla", store)).toBe(true);
  });
});

const connections = (orgId: string) =>
  `/api/organizations/${orgId}/whatsapp/connections`;

/** A token that controls `numbers` (phone number id → display number). */
const tokenFor = (numbers: Record<string, string>) => {
  const token = `token-${freshId()}`;
  graph.tokens.set(token, new Map(Object.entries(numbers)));
  return token;
};

/** A number's display form no earlier run used. */
const freshDisplay = () =>
  `+966 5${Math.floor(Math.random() * 1e8)
    .toString()
    .padStart(8, "0")}`;

const createNumber = (
  ws: { owner: Actor; orgId: string; agentId: string },
  body: Record<string, unknown>,
) =>
  call(ws.owner, "POST", connections(ws.orgId), {
    agentId: ws.agentId,
    ...body,
  });

describe("WhatsApp number trial", () => {
  beforeEach(() => {
    graph.requests.length = 0;
  });

  it("ends a new email's trial on a number another trial proved and redeemed", async () => {
    const phoneNumberId = freshId();
    const accessToken = tokenFor({ [phoneNumberId]: freshDisplay() });
    const first = await trialWorkspace("w1");
    expect(
      (await createNumber(first, { phoneNumberId, accessToken })).status,
    ).toBe(201);
    expect(graph.requests).toEqual([
      {
        url: `https://graph.facebook.com/v23.0/${phoneNumberId}?fields=display_phone_number`,
        method: "GET",
      },
    ]);
    expect(await isTrialRunning(first.orgId)).toBe(true);

    // The first workspace goes; the number comes back under a new email.
    await db.delete(organization).where(eq(organization.id, first.orgId));
    const second = await trialWorkspace("w2");
    expect(
      (await createNumber(second, { phoneNumberId, accessToken })).status,
    ).toBe(201);
    expect(await isTrialRunning(second.orgId)).toBe(false);
  });

  it("claims nothing without a token or when Meta refuses it", async () => {
    const phoneNumberId = freshId();
    const accessToken = tokenFor({ [phoneNumberId]: freshDisplay() });
    const noToken = await trialWorkspace("n2");
    expect((await createNumber(noToken, { phoneNumberId })).status).toBe(201);
    expect(graph.requests).toEqual([]);
    await db.delete(organization).where(eq(organization.id, noToken.orgId));

    // A token Meta does not accept for this number proves nothing.
    const refused = await trialWorkspace("r2");
    expect(
      (
        await createNumber(refused, {
          phoneNumberId,
          accessToken: tokenFor({ [freshId()]: freshDisplay() }),
        })
      ).status,
    ).toBe(201);
    expect(graph.requests).toHaveLength(1);
    await db.delete(organization).where(eq(organization.id, refused.orgId));

    // Neither redeemed the number: the first proven connect keeps its trial.
    const proven = await trialWorkspace("p2");
    expect(
      (await createNumber(proven, { phoneNumberId, accessToken })).status,
    ).toBe(201);
    expect(await isTrialRunning(proven.orgId)).toBe(true);
  });

  it("claims once a PATCH adds a token that passes", async () => {
    const phoneNumberId = freshId();
    const accessToken = tokenFor({ [phoneNumberId]: freshDisplay() });
    const first = await trialWorkspace("a1");
    expect(
      (await createNumber(first, { phoneNumberId, accessToken })).status,
    ).toBe(201);
    await db.delete(organization).where(eq(organization.id, first.orgId));

    const second = await trialWorkspace("a2");
    const created = await createNumber(second, { phoneNumberId });
    expect(created.status).toBe(201);
    expect(await isTrialRunning(second.orgId)).toBe(true);
    const { connection } = (await created.json()) as {
      connection: { id: string };
    };
    const path = `${connections(second.orgId)}/${connection.id}`;

    // A token Meta refuses changes nothing; one it accepts claims the number.
    const bad = tokenFor({});
    expect(
      (await call(second.owner, "PATCH", path, { accessToken: bad })).status,
    ).toBe(200);
    expect(await isTrialRunning(second.orgId)).toBe(true);
    expect(
      (await call(second.owner, "PATCH", path, { accessToken })).status,
    ).toBe(200);
    expect(await isTrialRunning(second.orgId)).toBe(false);
  });

  it("keys a test number once it is made live with its stored token", async () => {
    const phoneNumberId = freshId();
    const accessToken = tokenFor({ [phoneNumberId]: freshDisplay() });
    const first = await trialWorkspace("s1");
    expect(
      (await createNumber(first, { phoneNumberId, accessToken })).status,
    ).toBe(201);
    await db.delete(organization).where(eq(organization.id, first.orgId));

    const second = await trialWorkspace("s2");
    const created = await createNumber(second, {
      phoneNumberId,
      accessToken,
      sandbox: true,
    });
    expect(created.status).toBe(201);
    // A test number is not a customer line: not checked, trial runs on.
    expect(graph.requests).toHaveLength(1);
    expect(await isTrialRunning(second.orgId)).toBe(true);

    const { connection } = (await created.json()) as {
      connection: { id: string };
    };
    const live = await call(
      second.owner,
      "PATCH",
      `${connections(second.orgId)}/${connection.id}`,
      { sandbox: false },
    );
    expect(live.status).toBe(200);
    expect(await isTrialRunning(second.orgId)).toBe(false);
  });

  it("keys the verified number too, under a new phone number id", async () => {
    const display = freshDisplay();
    const firstId = freshId();
    const first = await trialWorkspace("e3");
    expect(
      (
        await createNumber(first, {
          phoneNumberId: firstId,
          accessToken: tokenFor({ [firstId]: display }),
        })
      ).status,
    ).toBe(201);

    // The same number moved to another Meta account gets a new id.
    const secondId = freshId();
    const second = await trialWorkspace("e4");
    expect(
      (
        await createNumber(second, {
          phoneNumberId: secondId,
          accessToken: tokenFor({ [secondId]: display.replace(/ /g, "-") }),
        })
      ).status,
    ).toBe(201);
    expect(await isTrialRunning(second.orgId)).toBe(false);
    expect(await isTrialRunning(first.orgId)).toBe(true);
  });
});

describe("Shopify shop trial (issue #686)", () => {
  /** What the verified OAuth callback hands over once Shopify approved. */
  const connectShop = (ws: { owner: Actor; orgId: string }, shop: string) =>
    connectShopifyShop({
      workspaceId: ws.orgId,
      userId: ws.owner.id,
      shop,
      accessToken: `shpat_${freshId()}`,
      authorizedAt: new Date(),
    });

  const shopDomain = () => `trial-key-${freshId()}.myshopify.com`;

  it("ends a new email's trial on a shop another trial connected", async () => {
    const shop = shopDomain();
    const first = await trialWorkspace("s3");
    expect(await connectShop(first, shop)).toEqual({ disconnected: 0 });
    const firstTrial = await trialOf(first.orgId);
    // Reconnecting the shop from the same workspace changes nothing.
    expect(await connectShop(first, shop)).toEqual({ disconnected: 0 });
    expect(await trialOf(first.orgId)).toEqual(firstTrial);
    expect(await isTrialRunning(first.orgId)).toBe(true);

    // The newest authorization takes the shop over, but not a new trial.
    const second = await trialWorkspace("s4");
    expect(await connectShop(second, shop)).toEqual({ disconnected: 1 });
    expect(await isTrialRunning(second.orgId)).toBe(false);
    expect(await isTrialRunning(first.orgId)).toBe(true);
    const [connected] = await db
      .select({ diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, second.orgId),
          eq(auditEvent.action, "integration.shopify_connected"),
        ),
      );
    expect(connected?.diff).toEqual({ shop, trialEnded: true });
  });

  it("lets two workspaces take over each other's shops at once", async () => {
    const shopX = shopDomain();
    const shopY = shopDomain();
    const x = await trialWorkspace("x1");
    const y = await trialWorkspace("y1");
    await connectShop(x, shopX);
    await connectShop(y, shopY);

    // Holds both workspaces' audit chains, so a swap stops at its first
    // audit event (in the other workspace, as it disconnects it): without
    // one lock order, both swaps get that far, each having deleted the
    // other's connection row, and then wait on each other.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: (pid: number) => void;
    const atLock = new Promise<number>((resolve) => {
      locked = resolve;
    });
    const blocker = db.transaction(async (tx) => {
      const [self] = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      for (const id of [x.orgId, y.orgId]) {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`audit_chain:${id}`}, 0))`,
        );
      }
      locked(self?.pid ?? 0);
      await held;
    });
    const blockerPid = await atLock;
    /** Backends waiting on the blocker, directly or behind one that is. */
    const waiting = async () => {
      const [row] = await db.execute<{ n: number }>(
        sql`with direct as (select pid from pg_stat_activity where ${blockerPid}::int = any(pg_blocking_pids(pid)))
          select count(*)::int as n from pg_stat_activity
          where pg_blocking_pids(pid) && (array[${blockerPid}::int] || array(select pid from direct))`,
      );
      return row?.n ?? 0;
    };
    const waitFor = async (count: number) => {
      for (let i = 0; i < 200 && (await waiting()) < count; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await waiting()).toBeGreaterThanOrEqual(count);
    };

    try {
      const xTakesY = connectShop(x, shopY);
      await waitFor(1);
      const yTakesX = connectShop(y, shopX);
      await waitFor(2);
      release();
      await blocker;
      const results = await Promise.allSettled([xTakesY, yTakesX]);
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
      ]);
    } finally {
      release();
      await blocker.catch(() => undefined);
    }

    const owners = await db
      .select({
        shop: shopifyConnection.shop,
        workspaceId: shopifyConnection.workspaceId,
      })
      .from(shopifyConnection)
      .where(inArray(shopifyConnection.shop, [shopX, shopY]));
    expect(new Map(owners.map((row) => [row.shop, row.workspaceId]))).toEqual(
      new Map([
        [shopX, y.orgId],
        [shopY, x.orgId],
      ]),
    );
    // Each took a shop the other's trial redeemed.
    expect(await isTrialRunning(x.orgId)).toBe(false);
    expect(await isTrialRunning(y.orgId)).toBe(false);
  });

  it("still refuses the shop after the redeeming workspace is deleted", async () => {
    const shop = shopDomain();
    const first = await trialWorkspace("s5");
    await connectShop(first, shop);
    await db.delete(organization).where(eq(organization.id, first.orgId));

    const next = await trialWorkspace("s6");
    await connectShop(next, shop);
    expect(await isTrialRunning(next.orgId)).toBe(false);
  });
});

describe("toE164", () => {
  it("normalizes Meta's display number", () => {
    expect(toE164("+966 55 123 4567")).toBe("+966551234567");
    expect(toE164("1 (555) 010-9999")).toBe("+15550109999");
    expect(toE164("0551234567")).toBeNull();
    expect(toE164("12")).toBeNull();
    expect(toE164(null)).toBeNull();
  });
});
