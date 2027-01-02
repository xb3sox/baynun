import { readFileSync } from "node:fs";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  auditEvent,
  contact,
  conversation,
  dataSource,
  demoBot,
  documentChunk,
  ingestionJob,
  member,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import {
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
  setTrustedProxyProviderForTest,
} from "../modules/abuse/rate-limiter";
import { resolveWorkspaceEntitlements } from "../modules/billing/entitlements";
import {
  DEMO_CHAT_TURNS_PER_BOT_PER_DAY,
  DEMO_CHAT_TURNS_PER_IP_PER_HOUR,
  DEMO_CREATE_DOMAIN_LIMIT_PER_DAY,
  DEMO_CREATE_IP_LIMIT_PER_HOUR,
  DEMO_TTL_MS,
  DEMO_WORKSPACE_ENTITLEMENTS,
  DEMO_WORKSPACE_ID,
  DEMO_WORKSPACE_SLUG,
  demoDomain,
  demoStoreName,
} from "../modules/demo/config";
import { deleteExpiredDemoBots } from "../modules/demo/retention";
import {
  claimDemoBot,
  claimDemoBotForUser,
  consumeDemoChatTurn,
  countDemoFunnel,
  createPublicDemoBot,
  createSalesDemoBots,
  demoStoreUrlSchema,
  getDemoBotStatus,
  listClaimTargets,
} from "../modules/demo/service";
import { crawlWebsite, isStorePolicyUrl } from "../modules/knowledge/crawler";
import { processSourceIngestion } from "../modules/knowledge/indexer";

import type { LookupAddress } from "node:dns";

/**
 * Issue #580: demo bot from a store URL. Creation (SSRF guard, abuse
 * limits), the public status, the chat caps, the claim flow and expiry.
 * DNS is faked; nothing is crawled, embedded or answered by a model.
 */

const ORIGIN = "http://localhost:3000";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const PUBLIC_DNS = {
  resolveDns: async (): Promise<LookupAddress[]> => [
    { address: "93.184.216.34", family: 4 },
  ],
};
const PRIVATE_DNS = {
  resolveDns: async (): Promise<LookupAddress[]> => [
    { address: "10.0.0.5", family: 4 },
  ],
};

const userIds: string[] = [];
const orgIds: string[] = [];
const tokens: string[] = [];
let ipCounter = 0;

/** A fresh client IP per call unless one is given. */
const from = (ip = `198.51.100.${(ipCounter += 1) % 250}`) =>
  new Headers({ "x-forwarded-for": ip });

/** Its own registrable domain per label, so the domain limit stays apart. */
const storeHost = (label: string) => `${label}-${RUN_ID}.test`;

const createDemo = async (
  label: string,
  options: { headers?: Headers; now?: Date } = {},
) => {
  const created = await createPublicDemoBot(
    {
      storeUrl: storeHost(label),
      locale: "ar",
      headers: options.headers ?? from(),
    },
    { deps: PUBLIC_DNS, now: options.now },
  );
  tokens.push(created.token);
  return created;
};

const findDemo = async (token: string) => {
  const [row] = await db.select().from(demoBot).where(eq(demoBot.token, token));
  if (!row) throw new Error("demo not found");
  return row;
};

/** The reading finished: source ready, its jobs done. */
const markReady = async (agentId: string) => {
  const sources = await db
    .update(dataSource)
    .set({ status: "ready" })
    .where(eq(dataSource.agentId, agentId))
    .returning({ id: dataSource.id });
  await db
    .update(ingestionJob)
    .set({ status: "completed" })
    .where(
      inArray(
        ingestionJob.sourceId,
        sources.map((source) => source.id),
      ),
    );
};

async function createUser(label: string, { verified = true } = {}) {
  const signUp = await auth.api.signUpEmail({
    body: {
      email: `demo-${label}-${RUN_ID}@example.com`,
      password: "TestPassword123!",
      name: label,
    },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: verified })
    .where(eq(user.id, signUp.user.id));
  return signUp.user.id;
}

/** The user's session cookie, as the browser would send it. */
async function signIn(label: string) {
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      email: `demo-${label}-${RUN_ID}@example.com`,
      password: "TestPassword123!",
    }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  return new Headers({ cookie, origin: ORIGIN });
}

async function createWorkspace(label: string, ownerId: string) {
  const org = await auth.api.createOrganization({
    body: {
      name: `Demo ${label} ${RUN_ID}`,
      slug: `demo-${label}-${RUN_ID}`,
      userId: ownerId,
    },
  });
  if (!org) throw new Error("workspace not created");
  orgIds.push(org.id);
  return org.id;
}

/** A stranger's chat with the demo, with a contact. */
async function seedVisitorChat(agentId: string) {
  const [person] = await db
    .insert(contact)
    .values({
      workspaceId: DEMO_WORKSPACE_ID,
      email: `visitor-${RUN_ID}@example.com`,
      visitorId: `vis-${RUN_ID}`,
    })
    .returning();
  const [chat] = await db
    .insert(conversation)
    .values({
      workspaceId: DEMO_WORKSPACE_ID,
      agentId,
      visitorId: `vis-${RUN_ID}`,
      channel: "hosted",
      contactId: person!.id,
    })
    .returning();
  return { contactId: person!.id, conversationId: chat!.id };
}

beforeEach(() => {
  resetRateLimiterStore();
  setRateLimitStoreForTest(memoryRateLimitStore);
  setTrustedProxyProviderForTest("forwarded");
});

afterEach(() => {
  setRateLimitStoreForTest(null);
  setTrustedProxyProviderForTest(null);
  resetRateLimiterStore();
});

afterAll(async () => {
  const rows = tokens.length
    ? await db
        .select({ agentId: demoBot.agentId })
        .from(demoBot)
        .where(inArray(demoBot.token, tokens))
    : [];
  const agentIds = rows.flatMap((row) => (row.agentId ? [row.agentId] : []));
  if (agentIds.length)
    await db.delete(agent).where(inArray(agent.id, agentIds));
  if (tokens.length)
    await db.delete(demoBot).where(inArray(demoBot.token, tokens));
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("demo creation", () => {
  it("creates an Arabic agent in the demo workspace with a queued, focused crawl", async () => {
    const now = new Date();
    const created = await createDemo("create", { now });
    const demo = await findDemo(created.token);

    expect(created.storeUrl).toBe(`https://${storeHost("create")}/`);
    expect(demo.domain).toBe(storeHost("create"));
    expect(demo.origin).toBe("public");
    expect(demo.expiresAt.getTime()).toBe(now.getTime() + DEMO_TTL_MS);

    const [bot] = await db
      .select()
      .from(agent)
      .where(eq(agent.id, demo.agentId!));
    expect(bot).toMatchObject({
      workspaceId: DEMO_WORKSPACE_ID,
      status: "active",
      branding: { language: "ar" },
    });

    const [source] = await db
      .select()
      .from(dataSource)
      .where(eq(dataSource.agentId, demo.agentId!));
    expect(source?.type).toBe("url");
    expect(source?.metadata).toMatchObject({
      focus: "store_policies",
      maxDepth: 1,
      maxPages: 10,
    });
    const jobs = await db
      .select()
      .from(ingestionJob)
      .where(eq(ingestionJob.sourceId, source!.id));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ type: "crawl", status: "queued" });
  });

  it("refuses private and malformed addresses (SSRF guard) and stores nothing", async () => {
    await expect(
      createPublicDemoBot(
        { storeUrl: storeHost("private"), locale: "ar", headers: from() },
        { deps: PRIVATE_DNS },
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      createPublicDemoBot(
        { storeUrl: "ftp://files.example.com", locale: "ar", headers: from() },
        { deps: PUBLIC_DNS },
      ),
    ).rejects.toThrow("Only http and https addresses");
    const rows = await db
      .select()
      .from(demoBot)
      .where(eq(demoBot.domain, storeHost("private")));
    expect(rows).toEqual([]);
  });

  it("refuses a mistyped store link before any DNS lookup (#1251)", async () => {
    let lookups = 0;
    // As on the live site: a bare word fails with a resolver error, not ENOTFOUND.
    const deps = {
      resolveDns: async (): Promise<LookupAddress[]> => {
        lookups += 1;
        throw Object.assign(new Error("lookup failed"), { code: "EAI_AGAIN" });
      },
    };
    for (const storeUrl of ["hello", "https://hello", "hello./shop"]) {
      expect(demoStoreUrlSchema.safeParse(storeUrl).success).toBe(false);
      await expect(
        createPublicDemoBot(
          { storeUrl, locale: "ar", headers: from() },
          { deps },
        ),
      ).rejects.toThrow("Not a website address");
    }
    expect(lookups).toBe(0);
  });

  it("limits demos per client IP", async () => {
    const ip = "203.0.113.40";
    for (let i = 0; i < DEMO_CREATE_IP_LIMIT_PER_HOUR; i++) {
      await createDemo(`ip-${i}`, { headers: from(ip) });
    }
    await expect(
      createDemo("ip-over", { headers: from(ip) }),
    ).rejects.toMatchObject({
      status: 429,
      code: "demo.rate_limited",
    });
    // Another IP is not affected.
    await expect(createDemo("ip-other")).resolves.toBeTruthy();
  });

  it("limits demos per store domain, whatever the IP", async () => {
    for (let i = 0; i < DEMO_CREATE_DOMAIN_LIMIT_PER_DAY; i++) {
      await createDemo("same-domain");
    }
    await expect(createDemo("same-domain")).rejects.toMatchObject({
      status: 429,
    });
    // "www." is the same store.
    await expect(
      createPublicDemoBot(
        {
          storeUrl: `www.${storeHost("same-domain")}`,
          locale: "ar",
          headers: from(),
        },
        { deps: PUBLIC_DNS },
      ),
    ).rejects.toMatchObject({ status: 429 });
  });

  it("sales mode builds demos for a list, reporting bad addresses", async () => {
    const adminId = await createUser("sales");
    const results = await createSalesDemoBots(
      {
        urls: [storeHost("sales-a"), "not a url", storeHost("sales-b")],
        locale: "ar",
        userId: adminId,
      },
      { deps: PUBLIC_DNS },
    );
    tokens.push(...results.flatMap((r) => (r.token ? [r.token] : [])));
    expect(results.map((r) => r.error)).toEqual([
      null,
      "demo.invalid_url",
      null,
    ]);
    const demo = await findDemo(results[0]!.token!);
    expect(demo).toMatchObject({ origin: "sales", createdBy: adminId });
  });

  it("gives a failed line back with its email", async () => {
    const adminId = await createUser("sales-line");
    const line = `${storeHost("sales-line")} owner@${RUN_ID}`;
    const results = await createSalesDemoBots(
      { urls: [` ${line} `], locale: "ar", userId: adminId },
      { deps: PUBLIC_DNS },
    );
    expect(results).toMatchObject([
      { line, token: null, error: "demo.invalid_email" },
    ]);

    // An address that fails while the demo is made keeps its email too.
    const email = `owner-${RUN_ID}@example.com`;
    const blocked = `${storeHost("sales-blocked")} ${email}`;
    const [failed] = await createSalesDemoBots(
      { urls: [blocked], locale: "ar", userId: adminId },
      { deps: PRIVATE_DNS },
    );
    expect(failed).toMatchObject({ line: blocked, token: null });
    expect(failed?.error).toBeTruthy();
  });

  it("returns the same demos when a list is sent again", async () => {
    const adminId = await createUser("sales-again");
    const otherId = await createUser("sales-other");
    const send = async (userId: string, batchId: string) => {
      const [result] = await createSalesDemoBots(
        { urls: [storeHost("sales-again")], locale: "ar", userId, batchId },
        { deps: PUBLIC_DNS },
      );
      tokens.push(result!.token!);
      return result!;
    };
    const batchId = crypto.randomUUID();
    // The second request lands while the first one is still running.
    const [first, again] = await Promise.all([
      send(adminId, batchId),
      send(adminId, batchId),
    ]);
    expect(again).toEqual(first);
    expect(await send(adminId, batchId)).toEqual(first);
    const built = () =>
      db
        .select({ token: demoBot.token })
        .from(demoBot)
        .where(eq(demoBot.domain, storeHost("sales-again")));
    expect(await built()).toHaveLength(1);

    // The link it gives back is the real key.
    await markReady((await findDemo(first.token!)).agentId!);
    const workspaceId = await createWorkspace("sales-other", otherId);
    await expect(
      claimDemoBot({
        token: again.token!,
        claimToken: again.claimToken,
        userId: otherId,
        workspaceId,
      }),
    ).resolves.toMatchObject({ workspaceId });

    // Another list, or another admin with the same id, gets its own demo.
    const next = await send(adminId, crypto.randomUUID());
    const other = await send(otherId, batchId);
    expect(new Set([first.token, next.token, other.token]).size).toBe(3);
    expect(new Set([first, next, other].map((r) => r.claimToken)).size).toBe(3);
  });

  it("gives the demo workspace its own capped limits", async () => {
    const { limits } = await resolveWorkspaceEntitlements(DEMO_WORKSPACE_ID);
    expect(limits).toEqual(DEMO_WORKSPACE_ENTITLEMENTS);
    expect(limits.allowTools).toBe(false);
    expect(limits.maxMonthlyWebLookups).toBe(0);
  });
});

describe("demo status", () => {
  it("shows reading, then the chat once a source is ready, then expiry", async () => {
    const created = await createDemo("status");
    const demo = await findDemo(created.token);

    const reading = await getDemoBotStatus(created.token);
    expect(reading).toMatchObject({ status: "indexing", agent: null });

    await markReady(demo.agentId!);
    const ready = await getDemoBotStatus(created.token);
    expect(ready.status).toBe("ready");
    expect(ready.agent?.workspaceSlug).toBe(DEMO_WORKSPACE_SLUG);

    const later = new Date(Date.now() + DEMO_TTL_MS + 1000);
    expect((await getDemoBotStatus(created.token, later)).status).toBe(
      "expired",
    );
  });

  it("answers 404 for an unknown token on the public route", async () => {
    const res = await appRouter.request(`${ORIGIN}/api/demo/nope-${RUN_ID}`);
    expect(res.status).toBe(404);
  });
});

describe("demo chat caps", () => {
  it("caps turns per client IP and per bot, and records the first chat", async () => {
    const created = await createDemo("chat");
    const { agentId } = await findDemo(created.token);
    const now = new Date();

    for (let i = 0; i < DEMO_CHAT_TURNS_PER_IP_PER_HOUR; i++) {
      await consumeDemoChatTurn({
        agentId: agentId!,
        clientIp: "203.0.113.50",
        now,
      });
    }
    await expect(
      consumeDemoChatTurn({ agentId: agentId!, clientIp: "203.0.113.50", now }),
    ).rejects.toMatchObject({ status: 429 });

    const left =
      DEMO_CHAT_TURNS_PER_BOT_PER_DAY - DEMO_CHAT_TURNS_PER_IP_PER_HOUR;
    for (let i = 0; i < left; i++) {
      await consumeDemoChatTurn({
        agentId: agentId!,
        clientIp: "203.0.113.51",
        now,
      });
    }
    await expect(
      consumeDemoChatTurn({ agentId: agentId!, clientIp: "203.0.113.52", now }),
    ).rejects.toMatchObject({ status: 429 });

    const demo = await findDemo(created.token);
    expect(demo.firstChattedAt).toEqual(now);
  });

  it("refuses the public chat of an expired demo before any model call", async () => {
    const created = await createDemo("chat-expired");
    const { agentId } = await findDemo(created.token);
    await db
      .update(demoBot)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(demoBot.token, created.token));

    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          channel: "hosted",
          messages: [
            { role: "user", parts: [{ type: "text", text: "مرحبا" }] },
          ],
        }),
      },
    );
    expect(res.status).toBe(410);
  });
});

describe("claim", () => {
  let ownerId = "";
  let workspaceId = "";

  beforeAll(async () => {
    ownerId = await createUser("owner");
    workspaceId = await createWorkspace("owner", ownerId);
  });

  it("moves the agent and its knowledge into the workspace, without the demo's chats", async () => {
    const created = await createDemo("claim");
    const { agentId } = await findDemo(created.token);
    await markReady(agentId!);
    const [source] = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(eq(dataSource.agentId, agentId!));
    await db.insert(documentChunk).values({
      sourceId: source!.id,
      workspaceId: DEMO_WORKSPACE_ID,
      agentId: agentId!,
      chunkIndex: 0,
      content: "الشحن خلال 3 أيام عمل",
      tokenCount: 5,
      embedding: Array.from({ length: 1536 }, () => 0.01),
    });
    const visitor = await seedVisitorChat(agentId!);
    const now = new Date();

    const result = await claimDemoBot({
      token: created.token,
      claimToken: created.claimToken,
      userId: ownerId,
      workspaceId,
      now,
    });
    expect(result).toEqual({ workspaceId, agentId });

    const [moved] = await db.select().from(agent).where(eq(agent.id, agentId!));
    expect(moved?.workspaceId).toBe(workspaceId);
    for (const table of [dataSource, documentChunk, ingestionJob]) {
      const rows = await db
        .select({ workspaceId: table.workspaceId })
        .from(table)
        .where(
          table === ingestionJob
            ? eq(ingestionJob.sourceId, source!.id)
            : eq(table.agentId, agentId!),
        );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.workspaceId === workspaceId)).toBe(true);
    }
    expect(
      await db
        .select()
        .from(conversation)
        .where(eq(conversation.id, visitor.conversationId)),
    ).toEqual([]);
    expect(
      await db.select().from(contact).where(eq(contact.id, visitor.contactId)),
    ).toEqual([]);

    const demo = await findDemo(created.token);
    expect(demo).toMatchObject({ claimedAt: now, claimedBy: ownerId });
    const audit = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, workspaceId),
          eq(auditEvent.action, "agent.demo_claimed"),
        ),
      );
    expect(audit).toHaveLength(1);
    expect((await getDemoBotStatus(created.token)).status).toBe("claimed");

    // Claimed once only.
    await expect(
      claimDemoBot({
        token: created.token,
        claimToken: created.claimToken,
        userId: ownerId,
        workspaceId,
      }),
    ).rejects.toMatchObject({ status: 409 });
    // The demo chat no longer applies to it.
    await expect(
      consumeDemoChatTurn({ agentId: agentId!, clientIp: null }),
    ).resolves.toBeUndefined();
  });

  it("refuses a member who is not an owner or admin, an outsider and the demo workspace", async () => {
    const created = await createDemo("claim-forbidden");
    await markReady((await findDemo(created.token)).agentId!);
    const memberId = await createUser("member");
    await db.insert(member).values({
      id: generateId(),
      organizationId: workspaceId,
      userId: memberId,
      role: "member",
      createdAt: new Date(),
    });
    const outsiderId = await createUser("outsider");

    for (const [userId, target] of [
      [memberId, workspaceId],
      [outsiderId, workspaceId],
      [ownerId, DEMO_WORKSPACE_ID],
    ] as const) {
      await expect(
        claimDemoBot({
          token: created.token,
          claimToken: created.claimToken,
          userId,
          workspaceId: target,
        }),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect((await findDemo(created.token)).claimedAt).toBeNull();
  });

  it("lists the workspaces the user may claim into, and claims into a new one", async () => {
    const created = await createDemo("claim-new");
    const { agentId } = await findDemo(created.token);
    await markReady(agentId!);
    const targets = await listClaimTargets(ownerId);
    expect(targets.map((target) => target.id)).toContain(workspaceId);
    expect(targets.map((target) => target.id)).not.toContain(DEMO_WORKSPACE_ID);

    const result = await claimDemoBotForUser({
      token: created.token,
      claimToken: created.claimToken,
      userId: ownerId,
      workspaceId: null,
      headers: await signIn("owner"),
    });
    orgIds.push(result.workspaceId);
    expect(result.agentId).toBe(agentId);
    expect(result.workspaceId).not.toBe(workspaceId);
    const [created2] = await db
      .select({ name: organization.name, slug: organization.slug })
      .from(organization)
      .where(eq(organization.id, result.workspaceId));
    expect(created2).toEqual({
      name: storeHost("claim-new"),
      slug: result.workspaceSlug,
    });
    expect(await listClaimTargets(ownerId)).toHaveLength(targets.length + 1);
  });

  it("refuses an expired demo and an unknown token", async () => {
    const created = await createDemo("claim-expired");
    await expect(
      claimDemoBot({
        token: created.token,
        claimToken: created.claimToken,
        userId: ownerId,
        workspaceId,
        now: new Date(Date.now() + DEMO_TTL_MS + 1000),
      }),
    ).rejects.toMatchObject({ status: 410 });
    await expect(
      claimDemoBot({ token: `nope-${RUN_ID}`, userId: ownerId, workspaceId }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("expiry", () => {
  it("deletes unclaimed demos after 14 days, keeping the funnel row and cost records", async () => {
    const since = new Date();
    const expired = await createDemo("expire");
    const kept = await createDemo("expire-fresh");
    const { agentId } = await findDemo(expired.token);
    const visitor = await seedVisitorChat(agentId!);
    const [cost] = await db
      .insert(aiCostEvent)
      .values({
        workspaceId: DEMO_WORKSPACE_ID,
        agentId: agentId!,
        model: "test-model",
        promptTokens: 1,
        completionTokens: 1,
        estimatedCostUsd: "0.0001",
      })
      .returning();
    await db
      .update(demoBot)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(demoBot.token, expired.token));

    expect(await deleteExpiredDemoBots()).toBeGreaterThanOrEqual(1);

    expect(await db.select().from(agent).where(eq(agent.id, agentId!))).toEqual(
      [],
    );
    expect((await findDemo(expired.token)).agentId).toBeNull();
    expect((await findDemo(kept.token)).agentId).not.toBeNull();
    expect(
      await db.select().from(contact).where(eq(contact.id, visitor.contactId)),
    ).toEqual([]);
    const [keptCost] = await db
      .select()
      .from(aiCostEvent)
      .where(eq(aiCostEvent.id, cost!.id));
    expect(keptCost?.agentId).toBeNull();
    await db.delete(aiCostEvent).where(eq(aiCostEvent.id, cost!.id));

    const funnel = await countDemoFunnel(since);
    expect(funnel.created).toBeGreaterThanOrEqual(2);
  });
});

describe("hardening (PR #643 review)", () => {
  let ownerId = "";
  let workspaceId = "";

  beforeAll(async () => {
    ownerId = await createUser("hard-owner");
    workspaceId = await createWorkspace("hard-owner", ownerId);
  });

  let workspaceCount = 0;
  /** Claims into a fresh workspace of the owner (a free plan holds 3 agents). */
  const claimAs = async (
    created: { token: string; claimToken: string | null },
    overrides: Partial<Parameters<typeof claimDemoBot>[0]> = {},
  ) => {
    workspaceId = await createWorkspace(
      `hard-${(workspaceCount += 1)}`,
      ownerId,
    );
    return claimDemoBot({
      token: created.token,
      claimToken: created.claimToken,
      userId: ownerId,
      workspaceId,
      ...overrides,
    });
  };

  it("refuses a claim while the store is still being read, and keeps everything in the demo workspace", async () => {
    const created = await createDemo("claim-indexing");
    const { agentId } = await findDemo(created.token);

    await expect(claimAs(created)).rejects.toMatchObject({
      status: 409,
      code: "demo.indexing",
    });
    await db
      .update(ingestionJob)
      .set({ status: "processing" })
      .where(eq(ingestionJob.workspaceId, DEMO_WORKSPACE_ID));
    await expect(claimAs(created)).rejects.toMatchObject({ status: 409 });
    const [bot] = await db.select().from(agent).where(eq(agent.id, agentId!));
    expect(bot?.workspaceId).toBe(DEMO_WORKSPACE_ID);

    await markReady(agentId!);
    const claimed = await claimAs(created);
    expect(claimed).toEqual({ workspaceId, agentId });
  });

  it("fences an ingestion attempt whose job left the captured workspace", async () => {
    const created = await createDemo("lease-workspace");
    const { agentId } = await findDemo(created.token);
    const [source] = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(eq(dataSource.agentId, agentId!));
    const [job] = await db
      .update(ingestionJob)
      .set({ status: "processing", attempts: 1, workspaceId })
      .where(eq(ingestionJob.sourceId, source!.id))
      .returning({ id: ingestionJob.id });

    await processSourceIngestion({
      workspaceId: DEMO_WORKSPACE_ID,
      sourceId: source!.id,
      jobId: job!.id,
      leaseAttempt: 1,
    }).catch(() => undefined);

    const [after] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, source!.id));
    expect(after?.status).toBe("pending");
    await db.delete(ingestionJob).where(eq(ingestionJob.id, job!.id));
  });

  it("sweeps visitor data a chat in flight left behind after a claim", async () => {
    const created = await createDemo("claim-inflight");
    const { agentId } = await findDemo(created.token);
    await markReady(agentId!);
    await claimAs(created);
    // A visitor turn that was running during the claim stored its chat in
    // the demo workspace after the purge.
    const late = await seedVisitorChat(agentId!);
    const [own] = await db
      .insert(conversation)
      .values({
        workspaceId,
        agentId: agentId!,
        visitorId: `own-${RUN_ID}`,
        channel: "hosted",
      })
      .returning();

    await deleteExpiredDemoBots();

    expect(
      await db
        .select()
        .from(conversation)
        .where(eq(conversation.id, late.conversationId)),
    ).toEqual([]);
    expect(
      await db.select().from(contact).where(eq(contact.id, late.contactId)),
    ).toEqual([]);
    // The new owner's own chats are not touched.
    expect(
      await db.select().from(conversation).where(eq(conversation.id, own!.id)),
    ).toHaveLength(1);
  });

  it("keeps the demo workspace's spend after a claim, even once the agent is deleted", async () => {
    const created = await createDemo("claim-spend");
    const { agentId } = await findDemo(created.token);
    await markReady(agentId!);
    const [cost] = await db
      .insert(aiCostEvent)
      .values({
        workspaceId: DEMO_WORKSPACE_ID,
        agentId: agentId!,
        model: "test-model",
        promptTokens: 1,
        completionTokens: 1,
        estimatedCostUsd: "0.0001",
      })
      .returning();

    await claimAs(created);
    await db.delete(agent).where(eq(agent.id, agentId!));

    const [kept] = await db
      .select()
      .from(aiCostEvent)
      .where(eq(aiCostEvent.id, cost!.id));
    expect(kept).toMatchObject({
      workspaceId: DEMO_WORKSPACE_ID,
      agentId: null,
    });
    await db.delete(aiCostEvent).where(eq(aiCostEvent.id, cost!.id));
  });

  it("claims only with the creator's claim token, never with the share link alone", async () => {
    const created = await createDemo("claim-secret");
    await markReady((await findDemo(created.token)).agentId!);
    expect(created.claimToken).toMatch(/^[\w-]{32,}$/);
    expect(created.claimToken).not.toBe(created.token);

    for (const claimToken of [null, created.token, `${created.claimToken}x`]) {
      await expect(claimAs(created, { claimToken })).rejects.toMatchObject({
        status: 403,
        code: "demo.claim_forbidden",
      });
    }
    // The public status (what the share link shows) never carries it.
    const status = await getDemoBotStatus(created.token);
    expect(JSON.stringify(status)).not.toContain(created.claimToken);
    expect((await findDemo(created.token)).claimedAt).toBeNull();
  });

  it("refuses a claim from an account whose email is not verified", async () => {
    const created = await createDemo("claim-unverified");
    await markReady((await findDemo(created.token)).agentId!);
    const unverifiedId = await createUser("unverified", { verified: false });
    const ownWorkspace = await createWorkspace("unverified", unverifiedId);
    await expect(
      claimAs(created, { userId: unverifiedId, workspaceId: ownWorkspace }),
    ).rejects.toMatchObject({ status: 403, code: "demo.verify_email" });
  });

  it("binds a sales demo to the invited email when one is given", async () => {
    const adminId = await createUser("sales-invite");
    const invitedId = await createUser("invited");
    const invitedWorkspace = await createWorkspace("invited", invitedId);
    const [invited, open] = await createSalesDemoBots(
      {
        urls: [
          `${storeHost("sales-invite")} demo-invited-${RUN_ID}@example.com`,
          storeHost("sales-open"),
        ],
        locale: "ar",
        userId: adminId,
      },
      { deps: PUBLIC_DNS },
    );
    tokens.push(invited!.token!, open!.token!);
    expect(invited).toMatchObject({ error: null, claimToken: null });
    expect(open?.claimToken).toBeTruthy();
    expect((await findDemo(invited!.token!)).invitedEmail).toBe(
      `demo-invited-${RUN_ID}@example.com`,
    );
    for (const row of [invited!, open!]) {
      await markReady((await findDemo(row.token!)).agentId!);
    }

    // Someone else cannot claim the invited demo.
    await expect(
      claimDemoBot({
        token: invited!.token!,
        claimToken: null,
        userId: ownerId,
        workspaceId,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      claimDemoBot({
        token: invited!.token!,
        claimToken: null,
        userId: invitedId,
        workspaceId: invitedWorkspace,
      }),
    ).resolves.toMatchObject({ workspaceId: invitedWorkspace });
    // Without an email, the sales claim token is the key.
    await expect(
      claimAs({ token: open!.token!, claimToken: open!.claimToken }),
    ).resolves.toMatchObject({ agentId: expect.any(String) });
  });

  it("checks the claim before creating a new workspace", async () => {
    const created = await createDemo("claim-new-check");
    const { agentId } = await findDemo(created.token);
    await markReady(agentId!);
    await claimAs(created);
    const before = await listClaimTargets(ownerId);
    await expect(
      claimDemoBotForUser({
        token: created.token,
        claimToken: created.claimToken,
        userId: ownerId,
        workspaceId: null,
        headers: await signIn("hard-owner"),
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await listClaimTargets(ownerId)).toHaveLength(before.length);
  });

  it("limits IPv6 clients per /64, for demos and for chat turns", async () => {
    for (let i = 1; i <= DEMO_CREATE_IP_LIMIT_PER_HOUR; i++) {
      await createDemo(`v6-${i}`, { headers: from(`2001:db8:a:b::${i}`) });
    }
    await expect(
      createDemo("v6-over", { headers: from("2001:db8:a:b:ffff:1:2:3") }),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      createDemo("v6-other", { headers: from("2001:db8:a:c::1") }),
    ).resolves.toBeTruthy();

    const created = await createDemo("v6-chat");
    const { agentId } = await findDemo(created.token);
    for (let i = 1; i <= DEMO_CHAT_TURNS_PER_IP_PER_HOUR; i++) {
      await consumeDemoChatTurn({
        agentId: agentId!,
        clientIp: `2001:db8:5:6::${i.toString(16)}`,
      });
    }
    await expect(
      consumeDemoChatTurn({ agentId: agentId!, clientIp: "2001:db8:5:6:1::1" }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it("counts the domain limit per registrable domain, without port or trailing dot, and only for demos created", async () => {
    expect(demoDomain("https://Shop.Store.com.sa./a")).toBe("store.com.sa");
    expect(demoDomain("https://www.store.com.sa:443/")).toBe("store.com.sa");
    expect(demoDomain("https://a.b.example.co.uk/")).toBe("example.co.uk");
    expect(demoDomain("https://shop.brand.net/")).toBe("brand.net");

    const base = `reg-${RUN_ID}.sa`;
    // Refused addresses (private DNS) do not use up the store's quota.
    for (let i = 0; i < DEMO_CREATE_DOMAIN_LIMIT_PER_DAY + 1; i++) {
      await expect(
        createPublicDemoBot(
          { storeUrl: `bad.${base}`, locale: "ar", headers: from() },
          { deps: PRIVATE_DNS },
        ),
      ).rejects.toMatchObject({ status: 403 });
    }
    const hosts = [`a.${base}`, `b.${base}.`, `www.${base}:443`];
    for (const host of hosts) {
      const created = await createPublicDemoBot(
        { storeUrl: host, locale: "ar", headers: from() },
        { deps: PUBLIC_DNS },
      );
      tokens.push(created.token);
    }
    await expect(
      createPublicDemoBot(
        { storeUrl: `c.${base}`, locale: "ar", headers: from() },
        { deps: PUBLIC_DNS },
      ),
    ).rejects.toMatchObject({ status: 429 });
  });

  it("keeps each store on a hosting platform in its own domain bucket, named by its host", () => {
    expect(demoDomain("https://a.myshopify.com/")).toBe("a.myshopify.com");
    expect(demoDomain("https://shop.b.myshopify.com/x")).toBe(
      "b.myshopify.com",
    );
    expect(demoDomain("https://papermoon.zid.store/")).toBe(
      "papermoon.zid.store",
    );
    expect(demoDomain("https://user.wixsite.com/site")).toBe(
      "user.wixsite.com",
    );
    expect(demoDomain("https://my-app.vercel.app/")).toBe("my-app.vercel.app");
    // Salla's free store links are paths on salla.sa.
    expect(demoDomain("https://salla.sa/AayonStore/faq")).toBe(
      "salla.sa/aayonstore",
    );
    expect(demoDomain("https://www.salla.sa/eraxis")).toBe("salla.sa/eraxis");
    expect(demoDomain("https://myshopify.com/")).toBe("myshopify.com");

    expect(demoStoreName("https://Shop.Store.com.sa./a")).toBe(
      "shop.store.com.sa",
    );
    expect(demoStoreName("https://www.store.com/")).toBe("store.com");
    expect(demoStoreName("https://salla.sa/eraxis/x")).toBe("salla.sa/eraxis");
  });

  it("lets three stores on one platform each reach their own limit", async () => {
    for (const store of ["one", "two", "three", "four"]) {
      const created = await createPublicDemoBot(
        {
          storeUrl: `${store}-${RUN_ID}.myshopify.com`,
          locale: "ar",
          headers: from(),
        },
        { deps: PUBLIC_DNS },
      );
      tokens.push(created.token);
      expect(created.domain).toBe(`${store}-${RUN_ID}.myshopify.com`);
    }
  });

  it("names the agent and a new workspace after the full store host", async () => {
    const host = `shop.named-${RUN_ID}.com`;
    const created = await createPublicDemoBot(
      { storeUrl: host, locale: "ar", headers: from() },
      { deps: PUBLIC_DNS },
    );
    tokens.push(created.token);
    const { agentId } = await findDemo(created.token);
    const [bot] = await db
      .select({ name: agent.name })
      .from(agent)
      .where(eq(agent.id, agentId!));
    expect(bot?.name).toBe(host);
    await markReady(agentId!);

    const result = await claimDemoBotForUser({
      token: created.token,
      claimToken: created.claimToken,
      userId: ownerId,
      workspaceId: null,
      headers: await signIn("hard-owner"),
    });
    orgIds.push(result.workspaceId);
    const [org] = await db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, result.workspaceId));
    expect(org?.name).toBe(host);
  });

  it("never creates more than the domain limit, even for parallel requests", async () => {
    const base = `race-${RUN_ID}.com`;
    const outcomes = await Promise.allSettled(
      Array.from({ length: DEMO_CREATE_DOMAIN_LIMIT_PER_DAY + 3 }, (_, i) =>
        createPublicDemoBot(
          { storeUrl: `s${i}.${base}`, locale: "ar", headers: from() },
          { deps: PUBLIC_DNS },
        ),
      ),
    );
    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") tokens.push(outcome.value.token);
    }
    const created = outcomes.filter((o) => o.status === "fulfilled");
    expect(created).toHaveLength(DEMO_CREATE_DOMAIN_LIMIT_PER_DAY);
    const rows = await db
      .select({ id: demoBot.id })
      .from(demoBot)
      .where(eq(demoBot.domain, base));
    expect(rows).toHaveLength(DEMO_CREATE_DOMAIN_LIMIT_PER_DAY);
  });

  it("sweeps the agent off demo-workspace cost records after a claim", async () => {
    const created = await createDemo("claim-late-cost");
    const { agentId } = await findDemo(created.token);
    await markReady(agentId!);
    await claimAs(created);
    // A visitor turn running during the claim records its cost afterwards.
    const [late] = await db
      .insert(aiCostEvent)
      .values({
        workspaceId: DEMO_WORKSPACE_ID,
        agentId: agentId!,
        model: "test-model",
        promptTokens: 1,
        completionTokens: 1,
        estimatedCostUsd: "0.0001",
      })
      .returning();

    await deleteExpiredDemoBots();

    const [kept] = await db
      .select()
      .from(aiCostEvent)
      .where(eq(aiCostEvent.id, late!.id));
    expect(kept).toMatchObject({
      workspaceId: DEMO_WORKSPACE_ID,
      agentId: null,
    });
    await db.delete(aiCostEvent).where(eq(aiCostEvent.id, late!.id));
  });

  it("accepts only the default web ports", async () => {
    for (const storeUrl of [
      `${storeHost("port")}:8080`,
      `http://${storeHost("port")}:22/`,
    ]) {
      await expect(
        createPublicDemoBot(
          { storeUrl, locale: "ar", headers: from() },
          { deps: PUBLIC_DNS },
        ),
      ).rejects.toThrow("Only ports 80 and 443");
    }
    const created = await createPublicDemoBot(
      {
        storeUrl: `http://${storeHost("port-80")}:80/`,
        locale: "ar",
        headers: from(),
      },
      { deps: PUBLIC_DNS },
    );
    tokens.push(created.token);
    expect(created.domain).toBe(storeHost("port-80"));
  });

  it("reserves the demo workspace and its slug in the migration", () => {
    const sql = readFileSync(
      new URL(
        "../../../db/migrations/0114_baynun_identifiers.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(sql).toMatch(
      new RegExp(
        `INSERT INTO "organization"[\\s\\S]*'${DEMO_WORKSPACE_ID}'[\\s\\S]*'${DEMO_WORKSPACE_SLUG}'[\\s\\S]*ON CONFLICT DO NOTHING`,
      ),
    );
    // The dev seed's workspace (Lighthouse, e2e) must not clash with it.
    const seed = readFileSync(
      new URL("../../../db/src/scripts/seed.ts", import.meta.url),
      "utf8",
    );
    expect(seed).not.toContain(`"${DEMO_WORKSPACE_SLUG}"`);
    expect(seed).not.toContain(`"${DEMO_WORKSPACE_ID}"`);
  });

  it("does not show the demo workspace's name as the shop", async () => {
    const created = await createDemo("widget-name");
    const { agentId } = await findDemo(created.token);
    const [bot] = await db
      .select({ slug: agent.slug })
      .from(agent)
      .where(eq(agent.id, agentId!));

    const res = await appRouter.request(
      `${ORIGIN}/api/widget/by-workspace/${DEMO_WORKSPACE_SLUG}/${bot!.slug}`,
      { headers: { origin: ORIGIN } },
    );
    const body = (await res.json()) as { agent: Record<string, unknown> };
    expect(res.status).toBe(200);
    expect(body.agent).not.toHaveProperty("workspaceName");
  });

  it("refuses every public widget route of an expired demo", async () => {
    const created = await createDemo("widget-expired");
    const { agentId } = await findDemo(created.token);
    const [bot] = await db
      .select({ slug: agent.slug })
      .from(agent)
      .where(eq(agent.id, agentId!));
    await db
      .update(demoBot)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(demoBot.token, created.token));

    for (const path of [
      `/api/widget/${agentId}/config`,
      `/api/widget/by-workspace/${DEMO_WORKSPACE_SLUG}/${bot!.slug}`,
      `/api/widget/by-slug/${bot!.slug}?workspace=${DEMO_WORKSPACE_SLUG}`,
    ]) {
      const res = await appRouter.request(`${ORIGIN}${path}`, {
        headers: { origin: ORIGIN },
      });
      expect({ path, status: res.status }).toEqual({ path, status: 410 });
    }
  });
});

describe("store policy crawl", () => {
  it("matches FAQ, shipping and returns paths, in English and Arabic", () => {
    expect(isStorePolicyUrl("https://s.example.com/pages/shipping")).toBe(true);
    expect(isStorePolicyUrl("https://s.example.com/faq")).toBe(true);
    expect(
      isStorePolicyUrl(
        `https://s.example.com/${encodeURIComponent("سياسة-الاسترجاع")}/page-1`,
      ),
    ).toBe(true);
    expect(isStorePolicyUrl("https://s.example.com/products/shoe")).toBe(false);
  });

  it("reads policy pages before other pages when prioritized", async () => {
    // A store home lists many products before its footer policy links.
    const products = Array.from({ length: 40 }, (_, i) => `/products/${i}`);
    const links = [...products, "/returns", "/faq"]
      .map((path) => `<a href="${path}">x</a>`)
      .join("");
    const result = await crawlWebsite(
      {
        seedUrl: "https://shop.example.org/",
        maxDepth: 1,
        maxPages: 3,
        prioritize: isStorePolicyUrl,
      },
      {
        resolveDns: PUBLIC_DNS.resolveDns,
        requestImpl: async (req) => ({
          status: 200,
          headers: { "content-type": "text/html" },
          bodyBuffer: Buffer.from(
            req.url.pathname === "/"
              ? `<html><body><p>Home</p>${links}</body></html>`
              : `<html><body><p>Page ${req.url.pathname}</p></body></html>`,
          ),
        }),
      },
    );
    expect(result.pages.map((page) => new URL(page.url).pathname)).toEqual([
      "/",
      "/returns",
      "/faq",
    ]);
  });
});
