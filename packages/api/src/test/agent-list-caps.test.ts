/**
 * Issue #44: the agents, releases and allowed-domains lists are bounded. The
 * agents list pages by a (created_at, id) cursor, the agent detail returns
 * the newest releases only (the live version is read by id, not found in that
 * page), and allowed domains are capped per agent, so their list is too.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { PLAN_ENTITLEMENTS } from "@workspace/billing";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  agentRelease,
  agentVersion,
  allowedDomain,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  AGENT_PAGE_LIMIT,
  AGENT_RELEASE_HISTORY_LIMIT,
  MAX_ALLOWED_DOMAINS_PER_AGENT,
} from "../modules/agents/limits";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

interface Owner {
  cookie: string;
  orgId: string;
}

async function createOwner(label: string): Promise<Owner> {
  const email = `i44-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: `I44 ${label}` },
  });
  createdUserIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));

  const signIn = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  const org = await auth.api.createOrganization({
    body: {
      name: `I44 Org ${label} ${RUN_ID}`,
      slug: `i44-${label}-${RUN_ID}`,
      userId: signUp.user.id,
    },
  });
  if (!org) throw new Error("Failed to create test organization");
  createdOrgIds.push(org.id);
  return { cookie, orgId: org.id };
}

function call(
  owner: Owner,
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  return appRouter.request(
    `${ORIGIN}/api/organizations/${owner.orgId}${path}`,
    {
      method: init.method ?? "GET",
      headers: {
        origin: ORIGIN,
        cookie: owner.cookie,
        ...(init.body === undefined
          ? {}
          : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
  );
}

const agentPageSchema = z.object({
  agents: z.array(z.object({ id: z.string() })),
  nextCursor: z.string().nullable(),
});

let owner: Owner;

beforeAll(async () => {
  owner = await createOwner("owner");
}, 30_000);

afterAll(async () => {
  if (createdOrgIds.length > 0) {
    await db
      .delete(organization)
      .where(inArray(organization.id, createdOrgIds));
  }
  if (createdUserIds.length > 0) {
    await db.delete(user).where(inArray(user.id, createdUserIds));
  }
}, 30_000);

describe("Issue #44: GET /agents pages by cursor", () => {
  let newestFirst: string[] = [];

  beforeAll(async () => {
    // Two agents share a timestamp: the id breaks the tie, as in ORDER BY.
    const base = Date.UTC(2026, 0, 1);
    const rows = [0, 1, 1].map((offset, i) => ({
      id: `i44-agent-${RUN_ID}-${i}`,
      workspaceId: owner.orgId,
      name: `Pager ${i}`,
      slug: `pager-${i}`,
      createdAt: new Date(base + offset * 1000),
    }));
    await db.insert(agent).values(rows);
    newestFirst = [rows[2]!.id, rows[1]!.id, rows[0]!.id];
  });

  it("returns pages newest first with a cursor to the next one", async () => {
    const first = await call(owner, "/agents?limit=2");
    expect(first.status).toBe(200);
    const page1 = agentPageSchema.parse(await first.json());
    expect(page1.agents.map((a) => a.id)).toEqual(newestFirst.slice(0, 2));
    expect(page1.nextCursor).not.toBeNull();

    const second = await call(
      owner,
      `/agents?limit=2&cursor=${page1.nextCursor}`,
    );
    expect(second.status).toBe(200);
    const page2 = agentPageSchema.parse(await second.json());
    expect(page2.agents.map((a) => a.id)).toEqual(newestFirst.slice(2));
    expect(page2.nextCursor).toBeNull();
  });

  it("returns every agent in one default page", async () => {
    const res = await call(owner, "/agents");
    const page = agentPageSchema.parse(await res.json());
    expect(page.agents.map((a) => a.id)).toEqual(newestFirst);
    expect(page.nextCursor).toBeNull();
    // The dashboard reads one page: it must hold any plan's agent quota.
    const largestQuota = Math.max(
      ...Object.values(PLAN_ENTITLEMENTS).map((plan) => plan.maxAgents),
    );
    expect(AGENT_PAGE_LIMIT).toBeGreaterThanOrEqual(largestQuota);
  });

  it("refuses a malformed cursor or an out-of-range limit", async () => {
    expect((await call(owner, "/agents?cursor=bogus")).status).toBe(422);
    expect(
      (await call(owner, `/agents?limit=${AGENT_PAGE_LIMIT + 1}`)).status,
    ).toBe(422);
  });
});

describe("Issue #44: GET /agents/:agentId bounds versions and releases", () => {
  const agentId = `i44-detail-${RUN_ID}`;
  let releaseIds: string[] = [];

  beforeAll(async () => {
    await db.insert(agent).values({
      id: agentId,
      workspaceId: owner.orgId,
      name: "Released",
      slug: "released",
    });
    const versions = [1, 2, 3].map((versionNumber) => ({
      id: `${agentId}-v${versionNumber}`,
      agentId,
      versionNumber,
      systemPrompt: "Answer from verified sources only.",
      refusalPhrase: "I do not know.",
      modelName: `model-v${versionNumber}`,
    }));
    await db.insert(agentVersion).values(versions);

    // More releases than the detail returns; the oldest (v1) is live, as
    // after a rollback, so the live version is not among the newest page.
    const total = AGENT_RELEASE_HISTORY_LIMIT + 2;
    const base = Date.UTC(2026, 0, 1);
    const releases = Array.from({ length: total }, (_, i) => ({
      id: `${agentId}-r${String(i).padStart(3, "0")}`,
      agentId,
      versionId: i === 0 ? versions[0]!.id : versions[1]!.id,
      publishedAt: new Date(base + i * 1000),
    }));
    await db.insert(agentRelease).values(releases);
    releaseIds = releases.map((r) => r.id);
    await db
      .update(agent)
      .set({ currentReleaseId: releases[0]!.id })
      .where(eq(agent.id, agentId));
  });

  it("returns the newest releases only and the live version by id", async () => {
    const res = await call(owner, `/agents/${agentId}`);
    expect(res.status).toBe(200);
    const body = z
      .object({
        latestVersion: z.object({ versionNumber: z.number() }).nullable(),
        activeModelName: z.string().nullable(),
        releases: z.array(z.object({ id: z.string() })),
      })
      .parse(await res.json());

    expect(body.latestVersion?.versionNumber).toBe(3);
    expect(body.activeModelName).toBe("model-v1");
    expect(body.releases.map((r) => r.id)).toEqual(
      [...releaseIds].reverse().slice(0, AGENT_RELEASE_HISTORY_LIMIT),
    );
  });
});

describe("Issue #44: allowed domains are capped per agent", () => {
  const agentId = `i44-domains-${RUN_ID}`;
  const domainsSchema = z.object({
    domains: z.array(z.object({ id: z.string(), domain: z.string() })),
  });

  beforeAll(async () => {
    await db.insert(agent).values({
      id: agentId,
      workspaceId: owner.orgId,
      name: "Domains",
      slug: "domains",
    });
    const base = Date.UTC(2026, 0, 1);
    await db.insert(allowedDomain).values(
      Array.from({ length: MAX_ALLOWED_DOMAINS_PER_AGENT }, (_, i) => ({
        id: `${agentId}-d${String(i).padStart(3, "0")}`,
        agentId,
        domain: `site${i}.example.com`,
        createdAt: new Date(base + i * 1000),
      })),
    );
  });

  it("refuses a domain past the cap until one is removed", async () => {
    const refused = await call(owner, `/agents/${agentId}/domains`, {
      method: "POST",
      body: { domain: "extra.example.com" },
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "agent.domain_limit_reached",
    );

    const listed = domainsSchema.parse(
      await (await call(owner, `/agents/${agentId}/domains`)).json(),
    );
    expect(listed.domains).toHaveLength(MAX_ALLOWED_DOMAINS_PER_AGENT);
    expect(listed.domains[0]?.domain).toBe("site0.example.com");

    const removed = await call(
      owner,
      `/agents/${agentId}/domains/${listed.domains[0]!.id}`,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(200);

    const added = await call(owner, `/agents/${agentId}/domains`, {
      method: "POST",
      body: { domain: "extra.example.com" },
    });
    expect(added.status).toBe(201);
  });
});
