import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  auditEvent,
  conversation,
  message,
  messageAttachment,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getDeleteUrl } from "@workspace/storage/server";

import { appRouter } from "../index";
import {
  checkAndConsumeRateLimits,
  extractClientIp,
  getRateLimiterStoreSizesForTest,
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
  setTrustedProxyProviderForTest,
} from "../modules/abuse/rate-limiter";
import {
  enforceWorkspaceIpRateLimit,
  enforceWorkspaceSessionAndQuotaRateLimits,
  resetAbuseServiceCaches,
} from "../modules/abuse/service";
import {
  extractRequestAuditMeta,
  GENESIS_AUDIT_HASH,
  recordAuditEvent,
  verifyWorkspaceAuditChain,
} from "../modules/audit/service";
import {
  DEFAULT_RAGAS_THRESHOLDS,
  evaluateBenchmarkRegression,
  formatRagasMarkdownReport,
  runGoldenSetBenchmark,
} from "../modules/evaluations/benchmark-runner";
import {
  createRagasEvaluationProvider,
  tokenSupportedInCorpus,
} from "../modules/evaluations/ragas-evaluator";
import { drainIngestionJobs } from "./knowledge-worker";

const ORIGIN = "http://localhost:3000";
const WIDGET_ORIGIN = "https://widget.partner-test.example";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const VALID_PNG_BASE64 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
).toString("base64");

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];
const uploadedS3Paths: string[] = [];

/** Runs `fn` with triggers off (local/CI test DB role is a superuser). */
async function asTriggerBypassingSuperuser(
  fn: (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  ) => Promise<unknown>,
) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await fn(tx);
  });
}

async function signUpAndGetCookie(email: string, name: string) {
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name },
  });
  createdUserIds.push(signUp.user.id);

  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));

  const signInRes = await appRouter.request(
    `${ORIGIN}/api/auth/sign-in/email`,
    {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    },
  );
  if (!signInRes.ok) {
    throw new Error(`Sign-in failed for ${email}: ${signInRes.status}`);
  }

  const cookie = signInRes.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  return { userId: signUp.user.id, cookie };
}

async function seedPublishedAgent(input: {
  workspaceId: string;
  cookie: string;
  name: string;
  slug: string;
  visionEnabled?: boolean;
}) {
  const agentRes = await appRouter.request(
    `${ORIGIN}/api/organizations/${input.workspaceId}/agents`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        cookie: input.cookie,
      },
      body: JSON.stringify({
        name: input.name,
        slug: input.slug,
      }),
    },
  );
  if (agentRes.status !== 201) {
    throw new Error(`Agent creation failed: ${agentRes.status}`);
  }
  const createdAgentId = z
    .object({ agent: z.object({ id: z.string() }) })
    .parse(await agentRes.json()).agent.id;

  if (input.visionEnabled) {
    const patchRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${input.workspaceId}/agents/${createdAgentId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: input.cookie,
        },
        body: JSON.stringify({ visionEnabled: true }),
      },
    );
    if (patchRes.status !== 200) {
      throw new Error(`Agent vision update failed: ${patchRes.status}`);
    }
  }

  const sourceRes = await appRouter.request(
    `${ORIGIN}/api/organizations/${input.workspaceId}/agents/${createdAgentId}/sources/inline`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        cookie: input.cookie,
      },
      body: JSON.stringify({
        name: "hardening-kb.txt",
        type: "text",
        contentType: "text/plain",
        content:
          "Annual plan customers qualify for a full refund within a 30-day refund window after purchase.",
      }),
    },
  );
  if (sourceRes.status !== 202) {
    throw new Error(`Source creation failed: ${sourceRes.status}`);
  }
  const [indexed] = await drainIngestionJobs(input.workspaceId);
  if (indexed?.status !== "ready") {
    throw new Error("Source indexing failed");
  }

  const domainRes = await appRouter.request(
    `${ORIGIN}/api/organizations/${input.workspaceId}/agents/${createdAgentId}/domains`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        cookie: input.cookie,
      },
      body: JSON.stringify({ domain: "widget.partner-test.example" }),
    },
  );
  if (domainRes.status !== 201) {
    throw new Error(`Allowed domain creation failed: ${domainRes.status}`);
  }

  const releaseRes = await appRouter.request(
    `${ORIGIN}/api/organizations/${input.workspaceId}/agents/${createdAgentId}/releases`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        cookie: input.cookie,
      },
      body: JSON.stringify({ changelog: "Publish P3 Slice 1 test release" }),
    },
  );
  if (releaseRes.status !== 201) {
    throw new Error(`Release publish failed: ${releaseRes.status}`);
  }

  return createdAgentId;
}

describe("Phase 3 Slice 1: Tamper-Evident Audit Log, Rate/Spend Controls & Ragas CI Benchmarks", () => {
  let ownerAUserId = "";
  let ownerACookie = "";
  let adminACookie = "";
  let memberACookie = "";
  let outsiderCookie = "";
  let orgAId = "";
  let orgBId = "";
  let agentAId = "";
  let agentBId = "";

  beforeAll(async () => {
    setTrustedProxyProviderForTest("forwarded");
    // These cases reset counters between steps, so they use the explicit
    // in-memory store; the shared Postgres store has its own tests.
    setRateLimitStoreForTest(memoryRateLimitStore);
    const ownerA = await signUpAndGetCookie(
      `p3s1-owner-a-${RUN_ID}@example.com`,
      "P3S1 Owner A",
    );
    ownerAUserId = ownerA.userId;
    ownerACookie = ownerA.cookie;

    const adminA = await signUpAndGetCookie(
      `p3s1-admin-a-${RUN_ID}@example.com`,
      "P3S1 Admin A",
    );
    adminACookie = adminA.cookie;

    const memberA = await signUpAndGetCookie(
      `p3s1-member-a-${RUN_ID}@example.com`,
      "P3S1 Member A",
    );
    memberACookie = memberA.cookie;

    const outsider = await signUpAndGetCookie(
      `p3s1-outsider-${RUN_ID}@example.com`,
      "P3S1 Outsider",
    );
    outsiderCookie = outsider.cookie;

    const orgA = await auth.api.createOrganization({
      body: {
        name: `P3S1 Org A ${RUN_ID}`,
        slug: `p3s1-org-a-${RUN_ID}`,
        userId: ownerA.userId,
      },
    });
    const orgB = await auth.api.createOrganization({
      body: {
        name: `P3S1 Org B ${RUN_ID}`,
        slug: `p3s1-org-b-${RUN_ID}`,
        userId: outsider.userId,
      },
    });
    if (!orgA || !orgB) {
      throw new Error("Failed to create test organizations");
    }
    orgAId = orgA.id;
    orgBId = orgB.id;
    createdOrgIds.push(orgAId, orgBId);

    await auth.api.addMember({
      body: {
        userId: adminA.userId,
        organizationId: orgAId,
        role: "admin",
      },
    });
    await auth.api.addMember({
      body: {
        userId: memberA.userId,
        organizationId: orgAId,
        role: "member",
      },
    });

    agentAId = await seedPublishedAgent({
      workspaceId: orgAId,
      cookie: ownerACookie,
      name: "P3S1 Agent A",
      slug: `p3s1-agent-a-${RUN_ID}`,
      visionEnabled: true,
    });
    agentBId = await seedPublishedAgent({
      workspaceId: orgBId,
      cookie: outsiderCookie,
      name: "P3S1 Agent B",
      slug: `p3s1-agent-b-${RUN_ID}`,
    });
  }, 45_000);

  afterAll(async () => {
    setTrustedProxyProviderForTest(null);
    setRateLimitStoreForTest(null);
    resetRateLimiterStore();
    resetAbuseServiceCaches();
    for (const path of uploadedS3Paths) {
      try {
        const { url } = await getDeleteUrl({ path });
        await fetch(url, { method: "DELETE" });
      } catch {
        // Ignore missing test objects
      }
    }
    if (createdOrgIds.length > 0) {
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(user).where(inArray(user.id, createdUserIds));
    }
  }, 30_000);

  describe("P3-03 (#47): Tamper-Evident Hash-Chained Audit Log", () => {
    it("chains privileged operations independently per workspace with RBAC and cursor pagination", async () => {
      const unauthAuditRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/audit`,
        { headers: { origin: ORIGIN } },
      );
      expect(unauthAuditRes.status).toBe(401);

      const outsiderAuditRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/audit`,
        { headers: { origin: ORIGIN, cookie: outsiderCookie } },
      );
      expect(outsiderAuditRes.status).toBe(403);

      const memberVerifyRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/audit/verify`,
        { headers: { origin: ORIGIN, cookie: memberACookie } },
      );
      expect(memberVerifyRes.status).toBe(403);

      // Ensure at least 2 chained events exist in orgA for pagination test
      await recordAuditEvent({
        workspaceId: orgAId,
        actorType: "user",
        actorId: ownerAUserId,
        action: "test.pagination_marker",
        resourceType: "agent",
        resourceId: agentAId,
      });

      const page1Res = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/audit?limit=1&order=asc`,
        { headers: { origin: ORIGIN, cookie: adminACookie } },
      );
      expect(page1Res.status).toBe(200);
      const page1Body = z
        .object({
          events: z.array(
            z.object({
              id: z.string(),
              sequenceNumber: z.number(),
              prevHash: z.string(),
              entryHash: z.string(),
              action: z.string(),
            }),
          ),
          nextCursorSequence: z.number().nullable(),
        })
        .parse(await page1Res.json());

      expect(page1Body.events).toHaveLength(1);
      expect(page1Body.events[0]?.sequenceNumber).toBe(1);
      expect(page1Body.events[0]?.prevHash).toBe(GENESIS_AUDIT_HASH);
      expect(page1Body.nextCursorSequence).toBe(1);

      const page2Res = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/audit?limit=1&order=asc&cursorSequence=1`,
        { headers: { origin: ORIGIN, cookie: adminACookie } },
      );
      expect(page2Res.status).toBe(200);
      const page2Body = z
        .object({
          events: z.array(
            z.object({
              sequenceNumber: z.number(),
            }),
          ),
        })
        .parse(await page2Res.json());
      expect(page2Body.events[0]?.sequenceNumber).toBe(2);

      const ownerVerifyARes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/audit/verify`,
        { headers: { origin: ORIGIN, cookie: ownerACookie } },
      );
      expect(ownerVerifyARes.status).toBe(200);
      const verifyABody = z
        .object({
          verification: z.object({
            valid: z.boolean(),
            totalEvents: z.number(),
            headSequenceNumber: z.number(),
            headHash: z.string(),
            firstFailure: z.null(),
          }),
        })
        .parse(await ownerVerifyARes.json());
      expect(verifyABody.verification.valid).toBe(true);
      expect(verifyABody.verification.totalEvents).toBeGreaterThanOrEqual(2);

      const verifyB = await verifyWorkspaceAuditChain(orgBId);
      expect(verifyB.valid).toBe(true);
      expect(verifyB.totalEvents).toBeGreaterThanOrEqual(1);
    });

    it("narrows the log by person and by time, never across workspaces", async () => {
      const marker = "test.filter_marker";
      const base = {
        action: marker,
        resourceType: "agent",
        resourceId: agentAId,
        actorId: ownerAUserId,
      };
      await recordAuditEvent({
        ...base,
        workspaceId: orgAId,
        actorType: "user",
      });
      // On someone's behalf, but not done by them.
      await recordAuditEvent({
        ...base,
        workspaceId: orgAId,
        actorType: "system",
      });
      await recordAuditEvent({
        ...base,
        workspaceId: orgBId,
        resourceId: "other-workspace",
        actorType: "user",
      });

      const read = (query: Record<string, string>, cookie = adminACookie) =>
        appRouter.request(
          `${ORIGIN}/api/organizations/${orgAId}/audit?${new URLSearchParams({
            action: marker,
            ...query,
          }).toString()}`,
          { headers: { origin: ORIGIN, cookie } },
        );
      const eventsOf = async (query: Record<string, string>) => {
        const res = await read(query);
        expect(res.status).toBe(200);
        return z
          .object({
            events: z.array(
              z.object({
                resourceId: z.string(),
                actor: z.object({ kind: z.string() }),
                createdAt: z.string(),
              }),
            ),
          })
          .parse(await res.json()).events;
      };

      expect(await eventsOf({})).toHaveLength(2);
      const byOwner = await eventsOf({ actorId: ownerAUserId });
      expect(byOwner).toHaveLength(1);
      expect(byOwner[0]).toMatchObject({
        resourceId: agentAId,
        actor: { kind: "person" },
      });
      expect(await eventsOf({ actorId: "someone-else" })).toEqual([]);

      const at = byOwner[0]?.createdAt ?? "";
      const own = { actorId: ownerAUserId };
      expect(await eventsOf({ ...own, from: at })).toHaveLength(1);
      expect(await eventsOf({ ...own, to: at })).toEqual([]);
      const later = new Date(new Date(at).getTime() + 1).toISOString();
      expect(await eventsOf({ ...own, from: later })).toEqual([]);
      expect(await eventsOf({ ...own, from: at, to: later })).toHaveLength(1);

      expect((await read({ from: "not-a-date" })).status).toBe(422);
      const filters = { ...own, from: at, to: later };
      expect((await read(filters, outsiderCookie)).status).toBe(403);
      expect((await read(filters, memberACookie)).status).toBe(403);
    });

    it("detects tampered row content and sequence gaps while handling concurrent writes", async () => {
      const tamperOrg = await auth.api.createOrganization({
        body: {
          name: `P3S1 Tamper Org ${RUN_ID}`,
          slug: `p3s1-tamper-${RUN_ID}`,
          userId: ownerAUserId,
        },
      });
      if (!tamperOrg) {
        throw new Error("Failed to create tamper test organization");
      }
      createdOrgIds.push(tamperOrg.id);

      await Promise.all([
        recordAuditEvent({
          workspaceId: tamperOrg.id,
          actorType: "system",
          action: "test.concurrent_1",
          resourceType: "test",
          resourceId: "res_1",
          diff: { b: 2, a: 1 },
        }),
        recordAuditEvent({
          workspaceId: tamperOrg.id,
          actorType: "system",
          action: "test.concurrent_2",
          resourceType: "test",
          resourceId: "res_2",
          diff: { nested: { z: true, a: false } },
        }),
        recordAuditEvent({
          workspaceId: tamperOrg.id,
          actorType: "system",
          action: "test.concurrent_3",
          resourceType: "test",
          resourceId: "res_3",
        }),
        recordAuditEvent({
          workspaceId: tamperOrg.id,
          actorType: "system",
          action: "test.concurrent_4",
          resourceType: "test",
          resourceId: "res_4",
        }),
        recordAuditEvent({
          workspaceId: tamperOrg.id,
          actorType: "system",
          action: "test.concurrent_5",
          resourceType: "test",
          resourceId: "res_5",
        }),
      ]);

      const initialVerify = await verifyWorkspaceAuditChain(tamperOrg.id);
      expect(initialVerify.valid).toBe(true);
      expect(initialVerify.totalEvents).toBe(5);
      expect(initialVerify.headSequenceNumber).toBe(5);

      const rows = await db
        .select()
        .from(auditEvent)
        .where(eq(auditEvent.workspaceId, tamperOrg.id))
        .orderBy(asc(auditEvent.sequenceNumber));
      const row2 = rows[1];
      expect(row2).toBeDefined();
      if (!row2) return;

      // Simulate an attacker with superuser access who bypasses the
      // append-only trigger (#48) and mutates row 2 without the MAC key.
      await asTriggerBypassingSuperuser((tx) =>
        tx
          .update(auditEvent)
          .set({ diff: { tampered: true } })
          .where(
            and(
              eq(auditEvent.id, row2.id),
              eq(auditEvent.workspaceId, tamperOrg.id),
            ),
          ),
      );

      const editVerifyRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${tamperOrg.id}/audit/verify`,
        { headers: { origin: ORIGIN, cookie: ownerACookie } },
      );
      expect(editVerifyRes.status).toBe(200);
      const editVerifyBody = z
        .object({
          verification: z.object({
            valid: z.boolean(),
            firstFailure: z.object({
              eventId: z.string(),
              sequenceNumber: z.number(),
              reason: z.string(),
            }),
          }),
        })
        .parse(await editVerifyRes.json());
      expect(editVerifyBody.verification.valid).toBe(false);
      expect(editVerifyBody.verification.firstFailure.reason).toBe(
        "entry_hash_mismatch",
      );
      expect(editVerifyBody.verification.firstFailure.eventId).toBe(row2.id);
      expect(editVerifyBody.verification.firstFailure.sequenceNumber).toBe(2);

      // Same bypass: delete row 2 and verify sequence gap detection
      await asTriggerBypassingSuperuser((tx) =>
        tx
          .delete(auditEvent)
          .where(
            and(
              eq(auditEvent.id, row2.id),
              eq(auditEvent.workspaceId, tamperOrg.id),
            ),
          ),
      );

      const deleteVerify = await verifyWorkspaceAuditChain(tamperOrg.id);
      expect(deleteVerify.valid).toBe(false);
      expect(deleteVerify.firstFailure?.reason).toBe("sequence_gap");
      expect(deleteVerify.firstFailure?.expectedSequenceNumber).toBe(2);
    });
  });

  describe("P3-04 (#48): Rate Limiting (IP/Session/Workspace) & Spend Caps", () => {
    it("extracts provider-scoped validated proxy IPs and isolates workspace LRU buckets from ephemeral IP floods", async () => {
      // "forwarded" mode reads rightmost valid XFF hop and ignores spoofed cf-connecting-ip
      expect(
        extractClientIp(
          new Headers({
            "cf-connecting-ip": "198.51.100.77",
            "x-forwarded-for": "198.51.100.1, invalid-spoof, 203.0.113.99",
          }),
          { provider: "forwarded" },
        ),
      ).toBe("203.0.113.99");

      // "vercel" mode trusts x-vercel-forwarded-for / x-real-ip, never spoofed cf-connecting-ip
      expect(
        extractClientIp(
          new Headers({
            "cf-connecting-ip": "198.51.100.77",
            "x-vercel-forwarded-for": "198.51.100.1, 203.0.113.45",
          }),
          { provider: "vercel" },
        ),
      ).toBe("203.0.113.45");
      expect(
        extractClientIp(new Headers({ "cf-connecting-ip": "198.51.100.77" }), {
          provider: "vercel",
        }),
      ).toBeNull();

      // "cloudflare" mode validates cf-connecting-ip and ignores XFF
      expect(
        extractClientIp(new Headers({ "cf-connecting-ip": "not-an-ip" }), {
          provider: "cloudflare",
        }),
      ).toBeNull();
      expect(
        extractClientIp(
          new Headers({
            "cf-connecting-ip": "2001:db8::42",
            "x-forwarded-for": "203.0.113.99",
          }),
          { provider: "cloudflare" },
        ),
      ).toBe("2001:db8::42");

      // "none" mode ignores all forwarding headers and only accepts validated socket remoteAddress
      expect(
        extractClientIp(
          new Headers({
            "cf-connecting-ip": "198.51.100.77",
            "x-forwarded-for": "203.0.113.99",
          }),
          { provider: "none" },
        ),
      ).toBeNull();
      expect(
        extractClientIp(
          new Headers({
            "x-forwarded-for": "203.0.113.99",
          }),
          { provider: "none", remoteAddress: "192.0.2.15" },
        ),
      ).toBe("192.0.2.15");

      // extractRequestAuditMeta resolves socket remoteAddress from Hono Context even when proxy headers are disabled
      const socketMetaApp = new Hono().get("/meta", (c) =>
        c.json(extractRequestAuditMeta(c)),
      );
      try {
        setTrustedProxyProviderForTest("none");
        const metaRes = await socketMetaApp.request(
          "/meta",
          {
            headers: {
              "x-forwarded-for": "203.0.113.99",
              "user-agent": "AuditSocketTest/1.0",
            },
          },
          { incoming: { socket: { remoteAddress: "198.51.100.8" } } },
        );
        expect(metaRes.status).toBe(200);
        const metaBody = z
          .object({
            ipAddress: z.string().nullable(),
            userAgent: z.string().nullable(),
          })
          .parse(await metaRes.json());
        expect(metaBody).toEqual({
          ipAddress: "198.51.100.8",
          userAgent: "AuditSocketTest/1.0",
        });
      } finally {
        setTrustedProxyProviderForTest("forwarded");
      }

      resetRateLimiterStore();
      const wsSeed = await checkAndConsumeRateLimits(
        [
          {
            scope: "workspace",
            key: "ws:keep-alive:workspace",
            limit: 2,
            windowMs: 60_000,
          },
        ],
        1_000_000,
      );
      expect(wsSeed.allowed).toBe(true);

      for (let i = 0; i < 10_200; i += 1) {
        await checkAndConsumeRateLimits(
          [
            {
              scope: "ip",
              key: `ws:flood:ip:192.0.2.${i}`,
              limit: 5,
              windowMs: 60_000,
            },
          ],
          1_000_000 + (i % 100),
        );
      }

      const sizes = getRateLimiterStoreSizesForTest();
      expect(sizes.ephemeral).toBeLessThanOrEqual(10_000);
      expect(sizes.workspace).toBe(1);

      // Segregated workspace bucket survived ephemeral flood cleanly
      const wsHit2 = await checkAndConsumeRateLimits(
        [
          {
            scope: "workspace",
            key: "ws:keep-alive:workspace",
            limit: 2,
            windowMs: 60_000,
          },
        ],
        1_000_200,
      );
      expect(wsHit2.allowed).toBe(true);
      const wsHit3Blocked = await checkAndConsumeRateLimits(
        [
          {
            scope: "workspace",
            key: "ws:keep-alive:workspace",
            limit: 2,
            windowMs: 60_000,
          },
        ],
        1_000_300,
      );
      expect(wsHit3Blocked.allowed).toBe(false);
      expect(wsHit3Blocked.exceeded?.scope).toBe("workspace");
    });

    it("enforces RBAC on abuse-controls GET and PATCH and records audit trail", async () => {
      const unauthRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        { headers: { origin: ORIGIN } },
      );
      expect(unauthRes.status).toBe(401);

      const outsiderRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        { headers: { origin: ORIGIN, cookie: outsiderCookie } },
      );
      expect(outsiderRes.status).toBe(403);

      const memberGetRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        { headers: { origin: ORIGIN, cookie: memberACookie } },
      );
      expect(memberGetRes.status).toBe(403);

      const adminGetRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        { headers: { origin: ORIGIN, cookie: adminACookie } },
      );
      expect(adminGetRes.status).toBe(200);

      const adminPatchRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: adminACookie,
          },
          body: JSON.stringify({ monthlySpendCapUsd: 10 }),
        },
      );
      expect(adminPatchRes.status).toBe(403);

      const memberPatchRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: memberACookie,
          },
          body: JSON.stringify({ monthlySpendCapUsd: 10 }),
        },
      );
      expect(memberPatchRes.status).toBe(403);

      const ownerPatchRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({ monthlySpendCapUsd: 25 }),
        },
      );
      expect(ownerPatchRes.status).toBe(200);
      const updatedBody = z
        .object({
          effectiveLimits: z.object({
            monthlySpendCapUsd: z.number(),
            monthlySpendCapSource: z.string(),
          }),
        })
        .parse(await ownerPatchRes.json());
      expect(updatedBody.effectiveLimits.monthlySpendCapUsd).toBe(25);
      expect(updatedBody.effectiveLimits.monthlySpendCapSource).toBe("custom");
    });

    it("enforces pre-auth IP vs post-auth session and workspace rate limits without pre-auth workspace DoS", async () => {
      // 1. Per-IP limit = 2 (spoofing visitorId on same IP still hits IP limit = 429)
      resetRateLimiterStore();
      resetAbuseServiceCaches();
      const setIpRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            ipRequestsPerMinute: 2,
            sessionRequestsPerMinute: 50,
            workspaceRequestsPerMinute: 50,
          }),
        },
      );
      expect(setIpRes.status).toBe(200);

      for (let i = 1; i <= 2; i += 1) {
        const res = await appRouter.request(
          `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: WIDGET_ORIGIN,
              "x-forwarded-for": "203.0.113.10",
            },
            body: JSON.stringify({
              visitorId: `ip-vis-${i}`,
              messages: [
                {
                  role: "user",
                  content: "What is the refund window for annual plans?",
                },
              ],
            }),
          },
        );
        expect(res.status).toBe(200);
        await res.text();
      }

      const ipBlockedRes = await appRouter.request(
        `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.10",
          },
          body: JSON.stringify({
            visitorId: "ip-vis-3",
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(ipBlockedRes.status).toBe(429);
      expect(
        Number(ipBlockedRes.headers.get("Retry-After")),
      ).toBeGreaterThanOrEqual(1);
      expect(ipBlockedRes.headers.get("X-RateLimit-Scope")).toBe("ip");

      const otherIpRes = await appRouter.request(
        `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.11",
          },
          body: JSON.stringify({
            visitorId: "ip-vis-other",
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(otherIpRes.status).toBe(200);
      await otherIpRes.text();

      // 2. Per-session limit = 2:
      //    a) Verified conversation token throttles session across distinct IPs
      //    b) Rotating body.visitorId on an unauthenticated new conversation from one IP still triggers anon:<ip> limit = 2
      resetRateLimiterStore();
      resetAbuseServiceCaches();
      const setSessionRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            ipRequestsPerMinute: 50,
            sessionRequestsPerMinute: 2,
            workspaceRequestsPerMinute: 50,
          }),
        },
      );
      expect(setSessionRes.status).toBe(200);

      const initConvRes = await appRouter.request(
        `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.21",
          },
          body: JSON.stringify({
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(initConvRes.status).toBe(200);
      const convId = initConvRes.headers.get("X-Conversation-Id") ?? "";
      const visitorToken = initConvRes.headers.get("X-Visitor-Token") ?? "";
      expect(convId.length).toBeGreaterThan(0);
      expect(visitorToken.length).toBeGreaterThan(0);
      await initConvRes.text();

      // Call 2 using authenticated conversationId + visitorToken on IP .21 (count for session=1 before call -> becomes 2; wait: initConv used anon:.21, so verified session starts at 0! Make 2 verified calls across different IPs, then 3rd hits 429)
      const verifiedCall1 = await appRouter.request(
        `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.22",
            "x-visitor-token": visitorToken,
          },
          body: JSON.stringify({
            conversationId: convId,
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(verifiedCall1.status).toBe(200);
      await verifiedCall1.text();

      const verifiedCall2 = await appRouter.request(
        `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.23",
            "x-visitor-token": visitorToken,
          },
          body: JSON.stringify({
            conversationId: convId,
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(verifiedCall2.status).toBe(200);
      await verifiedCall2.text();

      const sessionBlockedRes = await appRouter.request(
        `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.29",
            "x-visitor-token": visitorToken,
          },
          body: JSON.stringify({
            conversationId: convId,
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(sessionBlockedRes.status).toBe(429);
      expect(
        Number(sessionBlockedRes.headers.get("Retry-After")),
      ).toBeGreaterThanOrEqual(1);
      expect(sessionBlockedRes.headers.get("X-RateLimit-Scope")).toBe(
        "session",
      );

      // Rotating body.visitorId on new unauthenticated conversations on IP .25 still caps at 2
      for (let i = 1; i <= 2; i += 1) {
        const res = await appRouter.request(
          `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: WIDGET_ORIGIN,
              "x-forwarded-for": "203.0.113.25",
            },
            body: JSON.stringify({
              visitorId: `rotated-spoof-${i}`,
              messages: [
                {
                  role: "user",
                  content: "What is the refund window for annual plans?",
                },
              ],
            }),
          },
        );
        expect(res.status).toBe(200);
        await res.text();
      }

      const rotatedSpoofBlocked = await appRouter.request(
        `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.25",
          },
          body: JSON.stringify({
            visitorId: "rotated-spoof-3",
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(rotatedSpoofBlocked.status).toBe(429);
      expect(rotatedSpoofBlocked.headers.get("X-RateLimit-Scope")).toBe(
        "session",
      );

      // 3. Per-workspace limit = 2: unauthenticated forged-token floods on /escalate MUST return 401 WITHOUT consuming workspace bucket
      resetRateLimiterStore();
      resetAbuseServiceCaches();
      const setWsRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            ipRequestsPerMinute: 50,
            sessionRequestsPerMinute: 50,
            workspaceRequestsPerMinute: 2,
          }),
        },
      );
      expect(setWsRes.status).toBe(200);

      for (let i = 1; i <= 5; i += 1) {
        const unauthEscalate = await appRouter.request(
          `${ORIGIN}/api/widget/${agentAId}/conversations/${convId}/escalate`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: WIDGET_ORIGIN,
              "x-forwarded-for": `203.0.113.${60 + i}`,
              "x-visitor-token": "forged:token",
            },
            body: JSON.stringify({ reason: "user_request" }),
          },
        );
        expect(unauthEscalate.status).toBe(401);
      }

      // Genuine visitor calls STILL have the full 2-request workspace budget intact!
      for (let i = 1; i <= 2; i += 1) {
        const res = await appRouter.request(
          `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: WIDGET_ORIGIN,
              "x-forwarded-for": `203.0.113.${40 + i}`,
            },
            body: JSON.stringify({
              messages: [
                {
                  role: "user",
                  content: "What is the refund window for annual plans?",
                },
              ],
            }),
          },
        );
        expect(res.status).toBe(200);
        await res.text();
      }

      const wsBlockedRes = await appRouter.request(
        `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.49",
          },
          body: JSON.stringify({
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(wsBlockedRes.status).toBe(429);
      expect(
        Number(wsBlockedRes.headers.get("Retry-After")),
      ).toBeGreaterThanOrEqual(1);
      expect(wsBlockedRes.headers.get("X-RateLimit-Scope")).toBe("workspace");

      const orgBChatRes = await appRouter.request(
        `${ORIGIN}/api/widget/${agentBId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.49",
          },
          body: JSON.stringify({
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(orgBChatRes.status).toBe(200);
      await orgBChatRes.text();
    }, 30_000);

    it("halts AI spend across chat, attachments, and onboarding without corrupting state or spamming audit logs", async () => {
      resetRateLimiterStore();
      resetAbuseServiceCaches();

      // Upload a playground attachment while uncapped so we can test pre-mutation attachment safety when capped
      const initPlaygroundRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(initPlaygroundRes.status).toBe(200);
      const playgroundConvId =
        initPlaygroundRes.headers.get("X-Conversation-Id") ?? "";
      expect(playgroundConvId.length).toBeGreaterThan(0);
      await initPlaygroundRes.text();

      const uploadRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/chat/conversations/${playgroundConvId}/attachments`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            filename: "receipt.png",
            contentType: "image/png",
            base64: VALID_PNG_BASE64,
          }),
        },
      );
      expect(uploadRes.status).toBe(201);
      const uploadBody = z
        .object({
          attachment: z.object({ id: z.string() }),
        })
        .parse(await uploadRes.json());
      const [uploadedAttRow] = await db
        .select({ storagePath: messageAttachment.storagePath })
        .from(messageAttachment)
        .where(eq(messageAttachment.id, uploadBody.attachment.id))
        .limit(1);
      if (uploadedAttRow?.storagePath) {
        uploadedS3Paths.push(uploadedAttRow.storagePath);
      }

      await db.insert(aiCostEvent).values({
        workspaceId: orgAId,
        agentId: agentAId,
        model: "gpt-4o-mini",
        promptTokens: 1000,
        completionTokens: 500,
        estimatedCostUsd: "2.500000",
      });

      const [beforeCost] = await db
        .select({
          count: sql<number>`COUNT(*)::int`,
          totalUsd: sql<number>`COALESCE(SUM(${aiCostEvent.estimatedCostUsd}::numeric), 0)::float8`,
        })
        .from(aiCostEvent)
        .where(eq(aiCostEvent.workspaceId, orgAId));
      expect(beforeCost?.totalUsd).toBeGreaterThanOrEqual(2.5);

      const [beforeMsgCount] = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(message)
        .where(eq(message.conversationId, playgroundConvId));

      // Set monthly spend cap ($2.00) below accumulated monthly spend ($2.50+) while restoring rate limits
      const capRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            monthlySpendCapUsd: 2,
            ipRequestsPerMinute: null,
            sessionRequestsPerMinute: null,
            workspaceRequestsPerMinute: null,
          }),
        },
      );
      expect(capRes.status).toBe(200);

      // 1. Widget turn blocked with 429 + Retry-After and creates zero conversations
      const [convBefore] = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(conversation)
        .where(eq(conversation.workspaceId, orgAId));

      const widgetBlocked = await appRouter.request(
        `${ORIGIN}/api/widget/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: WIDGET_ORIGIN,
            "x-forwarded-for": "203.0.113.88",
          },
          body: JSON.stringify({
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(widgetBlocked.status).toBe(429);
      expect(
        Number(widgetBlocked.headers.get("Retry-After")),
      ).toBeGreaterThanOrEqual(1);
      expect(widgetBlocked.headers.get("X-Spend-Cap-Exceeded")).toBe("true");

      const [convAfterBlocked] = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(conversation)
        .where(eq(conversation.workspaceId, orgAId));
      expect(convAfterBlocked?.count).toBe(convBefore?.count);

      // 2. Playground turn with pending attachment blocked BEFORE mutating messages or linking attachment
      const playgroundBlocked = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            conversationId: playgroundConvId,
            attachmentIds: [uploadBody.attachment.id],
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(playgroundBlocked.status).toBe(429);
      expect(playgroundBlocked.headers.get("X-Spend-Cap-Exceeded")).toBe(
        "true",
      );

      const [stillUnlinkedAtt] = await db
        .select({ messageId: messageAttachment.messageId })
        .from(messageAttachment)
        .where(eq(messageAttachment.id, uploadBody.attachment.id));
      expect(stillUnlinkedAtt?.messageId).toBeNull();

      const [duringCapMsgCount] = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(message)
        .where(eq(message.conversationId, playgroundConvId));
      expect(duringCapMsgCount?.count).toBe(beforeMsgCount?.count);

      // 3. Onboarding wizard blocked upfront without inserting orphan draft agent
      const blockedSlug = `blocked-onboard-${RUN_ID}`;
      const onboardBlocked = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/agents/onboarding`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            name: "Blocked Onboarding Agent",
            slug: blockedSlug,
            sourceName: "onboard.txt",
            sourceContent:
              "Annual plan customers qualify for a full refund within a 30-day window.",
            testQuestion: "What is the refund window for annual plans?",
          }),
        },
      );
      expect(onboardBlocked.status).toBe(429);
      expect(onboardBlocked.headers.get("X-Spend-Cap-Exceeded")).toBe("true");

      const [orphanAgent] = await db
        .select({ id: agent.id })
        .from(agent)
        .where(and(eq(agent.workspaceId, orgAId), eq(agent.slug, blockedSlug)));
      expect(orphanAgent).toBeUndefined();

      // 4. Vision-enabled attachment upload blocked BEFORE S3/vision spend
      const visionUploadBlocked = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/chat/conversations/${playgroundConvId}/attachments`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            filename: "blocked-receipt.png",
            contentType: "image/png",
            base64: VALID_PNG_BASE64,
          }),
        },
      );
      expect(visionUploadBlocked.status).toBe(429);
      expect(visionUploadBlocked.headers.get("X-Spend-Cap-Exceeded")).toBe(
        "true",
      );

      // 5. Spend unchanged and spend_cap_blocked audit event deduplicated to 1 within 60s cooldown
      const [duringCapCost] = await db
        .select({
          count: sql<number>`COUNT(*)::int`,
          totalUsd: sql<number>`COALESCE(SUM(${aiCostEvent.estimatedCostUsd}::numeric), 0)::float8`,
        })
        .from(aiCostEvent)
        .where(eq(aiCostEvent.workspaceId, orgAId));

      expect(duringCapCost?.count).toBe(beforeCost?.count);
      expect(duringCapCost?.totalUsd).toBe(beforeCost?.totalUsd);

      const blockedAuditRows = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgAId),
            eq(auditEvent.action, "workspace.spend_cap_blocked"),
          ),
        );
      expect(blockedAuditRows).toHaveLength(1);

      // 6. Raise cap above current spend -> retried turn with previously blocked attachment succeeds cleanly!
      const raiseCapRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({ monthlySpendCapUsd: 25 }),
        },
      );
      expect(raiseCapRes.status).toBe(200);

      const resumedRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/agents/${agentAId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({
            conversationId: playgroundConvId,
            attachmentIds: [uploadBody.attachment.id],
            messages: [
              {
                role: "user",
                content: "What is the refund window for annual plans?",
              },
            ],
          }),
        },
      );
      expect(resumedRes.status).toBe(200);
      expect(resumedRes.headers.get("X-Refusal")).toBeNull();
      await resumedRes.text();

      const [linkedAtt] = await db
        .select({ messageId: messageAttachment.messageId })
        .from(messageAttachment)
        .where(eq(messageAttachment.id, uploadBody.attachment.id));
      expect(linkedAtt?.messageId).not.toBeNull();

      const [afterResumeCost] = await db
        .select({
          count: sql<number>`COUNT(*)::int`,
          totalUsd: sql<number>`COALESCE(SUM(${aiCostEvent.estimatedCostUsd}::numeric), 0)::float8`,
        })
        .from(aiCostEvent)
        .where(eq(aiCostEvent.workspaceId, orgAId));
      expect(afterResumeCost?.count).toBeGreaterThan(beforeCost?.count ?? 0);
      expect(afterResumeCost?.totalUsd).toBeGreaterThan(
        beforeCost?.totalUsd ?? 0,
      );

      const finalVerifyA = await verifyWorkspaceAuditChain(orgAId);
      expect(finalVerifyA.valid).toBe(true);
    }, 30_000);

    it("skips shared IP/anon bucketing when clientIp is null and enforces /api/ai/chat org, validation, and spend-cap guards", async () => {
      resetRateLimiterStore();
      resetAbuseServiceCaches();

      // Set strict IP=1, session=1, workspace=2 limits on orgB to prove null IPs do not collapse into a shared IP/session bucket
      const patchOrgBRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgBId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: outsiderCookie,
          },
          body: JSON.stringify({
            ipRequestsPerMinute: 1,
            sessionRequestsPerMinute: 1,
            workspaceRequestsPerMinute: 2,
          }),
        },
      );
      expect(patchOrgBRes.status).toBe(200);

      // With clientIp=null and sessionKey=null, IP & anon session buckets are skipped, while workspace quota (2) still applies
      const nullIpHeaders1 = await enforceWorkspaceIpRateLimit({
        workspaceId: orgBId,
        clientIp: null,
      });
      expect(nullIpHeaders1).toEqual({});
      await enforceWorkspaceSessionAndQuotaRateLimits({
        workspaceId: orgBId,
        sessionKey: null,
      });

      const nullIpHeaders2 = await enforceWorkspaceIpRateLimit({
        workspaceId: orgBId,
        clientIp: null,
      });
      expect(nullIpHeaders2).toEqual({});
      await enforceWorkspaceSessionAndQuotaRateLimits({
        workspaceId: orgBId,
        sessionKey: null,
      });

      // 3rd call hits workspace quota cleanly rather than IP or session limit
      await expect(
        enforceWorkspaceSessionAndQuotaRateLimits({
          workspaceId: orgBId,
          sessionKey: null,
        }),
      ).rejects.toThrow("Rate limit exceeded for workspace.");

      resetRateLimiterStore();
      resetAbuseServiceCaches();

      // /api/ai/chat hardening checks
      const unauthAiRes = await appRouter.request(`${ORIGIN}/api/ai/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Hello" }],
        }),
      });
      expect(unauthAiRes.status).toBe(401);

      const noOrgAiRes = await appRouter.request(`${ORIGIN}/api/ai/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerACookie,
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Hello" }],
        }),
      });
      expect(noOrgAiRes.status).toBe(403);
      const noOrgBody = z
        .object({ code: z.string() })
        .parse(await noOrgAiRes.json());
      expect(noOrgBody.code).toBe("organization.required");

      const setActiveRes = await appRouter.request(
        `${ORIGIN}/api/auth/organization/set-active`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerACookie,
          },
          body: JSON.stringify({ organizationId: orgAId }),
        },
      );
      expect(setActiveRes.status).toBe(200);

      const cookieJar = new Map<string, string>();
      for (const pair of ownerACookie.split(/;\s*/)) {
        const eqIdx = pair.indexOf("=");
        if (eqIdx > 0) {
          cookieJar.set(pair.slice(0, eqIdx), pair.slice(eqIdx + 1));
        }
      }
      for (const rawSetCookie of setActiveRes.headers.getSetCookie()) {
        const pair = rawSetCookie.split(";")[0] ?? "";
        const eqIdx = pair.indexOf("=");
        if (eqIdx > 0) {
          cookieJar.set(pair.slice(0, eqIdx), pair.slice(eqIdx + 1));
        }
      }
      const activeOwnerCookie = Array.from(cookieJar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");

      const emptyAiRes = await appRouter.request(`${ORIGIN}/api/ai/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: activeOwnerCookie,
        },
        body: JSON.stringify({
          messages: [{ role: "user", parts: [{ type: "text", text: "   " }] }],
        }),
      });
      expect(emptyAiRes.status).toBe(400);

      // Lower orgA cap below recorded monthly spend -> /api/ai/chat is halted with 429 + X-Spend-Cap-Exceeded
      const lowerCapRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgAId}/abuse-controls`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: activeOwnerCookie,
          },
          body: JSON.stringify({ monthlySpendCapUsd: 1 }),
        },
      );
      expect(lowerCapRes.status).toBe(200);

      const spendBlockedAiRes = await appRouter.request(
        `${ORIGIN}/api/ai/chat`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: activeOwnerCookie,
          },
          body: JSON.stringify({
            messages: [{ role: "user", content: "Explain workspace caps" }],
          }),
        },
      );
      expect(spendBlockedAiRes.status).toBe(429);
      expect(spendBlockedAiRes.headers.get("X-Spend-Cap-Exceeded")).toBe(
        "true",
      );
      expect(
        Number(spendBlockedAiRes.headers.get("Retry-After")),
      ).toBeGreaterThanOrEqual(1);
    });
  });

  describe("P3-02 (#46): Ragas Golden Benchmark & CI Regression Gate", () => {
    it("avoids false 4-char prefix token matches while matching inflections accurately", () => {
      expect(tokenSupportedInCorpus("refund", ["refuse", "policy"])).toBe(
        false,
      );
      expect(tokenSupportedInCorpus("billing", ["billion", "payment"])).toBe(
        false,
      );
      expect(tokenSupportedInCorpus("contract", ["contradict"])).toBe(false);
      expect(tokenSupportedInCorpus("plans", ["annual", "plan"])).toBe(true);
      expect(tokenSupportedInCorpus("deleted", ["delete", "sources"])).toBe(
        true,
      );
      expect(tokenSupportedInCorpus("invoices", ["invoice", "pdf"])).toBe(true);
    });

    it("runs full 50-question golden benchmark, passes strict answerable-only thresholds, and generates markdown report", async () => {
      const report = await runGoldenSetBenchmark({ commitSha: "testsha1" });
      expect(report.generationMode).toBe("deterministic");
      expect(report.evaluatorMode).toBe("heuristic-ragas");
      expect(report.summary.totalQuestions).toBe(50);
      expect(report.summary.answerableCount).toBe(35);
      expect(report.summary.outOfDomainCount).toBe(15);
      expect(report.summary.answeredCount).toBeGreaterThanOrEqual(34);
      expect(report.summary.faithfulness).toBeGreaterThanOrEqual(
        DEFAULT_RAGAS_THRESHOLDS.minFaithfulness,
      );
      expect(report.summary.answerRelevance).toBeGreaterThanOrEqual(
        DEFAULT_RAGAS_THRESHOLDS.minAnswerRelevance,
      );
      expect(report.summary.contextRelevance).toBeGreaterThanOrEqual(
        DEFAULT_RAGAS_THRESHOLDS.minContextRelevance,
      );
      expect(report.summary.citationValidity).toBe(1);
      expect(report.summary.refusalPrecision).toBe(1);
      expect(report.summary.answerableRate).toBeGreaterThanOrEqual(
        DEFAULT_RAGAS_THRESHOLDS.minAnswerableRate,
      );

      const regression = evaluateBenchmarkRegression(report.summary, null);
      expect(regression.passed).toBe(true);
      expect(regression.failures).toHaveLength(0);

      const markdown = formatRagasMarkdownReport(report, [], regression);
      expect(markdown).toContain("# Ragas RAG Benchmark Report");
      expect(markdown).toContain("- **Status:** PASS");
      expect(markdown).toContain("- **Generation Mode:** `deterministic`");
      expect(markdown).toContain("- **Evaluator Mode:** `heuristic-ragas`");
      expect(markdown).toContain("Faithfulness (Grounding)");
      expect(markdown).toContain("Historical Trend (Recent Runs)");
    }, 45_000);

    it("fails regression gate on phantom citations, degraded faithfulness, refusal misses, or citation/refusal trend drops", async () => {
      const evaluator = createRagasEvaluationProvider();
      const phantomResult = await evaluator.evaluateFixture({
        workspaceId: orgAId,
        id: "phantom-check",
        question: "What is the refund window for annual plans?",
        retrievedContext: [
          "Annual plans qualify for a full refund within 30 days.",
        ],
        generatedAnswer:
          "Annual plans qualify for a full refund within 30 days [99].",
      });
      expect(phantomResult.groundedness).toBe(0);
      expect(phantomResult.refusalCompliant).toBe(false);
      expect(phantomResult.passed).toBe(false);

      const degradedSummary = {
        totalQuestions: 50,
        answerableCount: 35,
        outOfDomainCount: 15,
        answeredCount: 35,
        answerableRate: 1,
        faithfulness: 0.88,
        answerRelevance: 0.96,
        contextRelevance: 0.94,
        citationValidity: 0.95,
        refusalPrecision: 0.9333,
        overallPassRate: 0.86,
        avgRetrievalMs: 10,
      };
      const gateFailure = evaluateBenchmarkRegression(degradedSummary, null);
      expect(gateFailure.passed).toBe(false);
      expect(
        gateFailure.failures.some((msg) => msg.includes("Faithfulness")),
      ).toBe(true);
      expect(
        gateFailure.failures.some((msg) => msg.includes("Citation validity")),
      ).toBe(true);
      expect(
        gateFailure.failures.some((msg) => msg.includes("Refusal precision")),
      ).toBe(true);

      const previousEntry = {
        timestamp: "2026-11-18T00:00:00.000Z",
        commitSha: "prev1234",
        datasetVersion: "v0",
        generationMode: "deterministic" as const,
        evaluatorMode: "heuristic-ragas" as const,
        faithfulness: 1,
        answerRelevance: 0.98,
        contextRelevance: 0.96,
        citationValidity: 1,
        refusalPrecision: 1,
        answerableRate: 1,
        overallPassRate: 1,
        avgRetrievalMs: 10,
      };
      const droppedSummary = {
        totalQuestions: 50,
        answerableCount: 35,
        outOfDomainCount: 15,
        answeredCount: 35,
        answerableRate: 1,
        faithfulness: 0.955,
        answerRelevance: 0.98,
        contextRelevance: 0.96,
        citationValidity: 0.94,
        refusalPrecision: 0.93,
        overallPassRate: 0.9,
        avgRetrievalMs: 10,
      };
      const relaxedThresholds = {
        ...DEFAULT_RAGAS_THRESHOLDS,
        minCitationValidity: 0.8,
        minRefusalPrecision: 0.8,
      };
      const trendFailure = evaluateBenchmarkRegression(
        droppedSummary,
        previousEntry,
        relaxedThresholds,
      );
      expect(trendFailure.passed).toBe(false);
      expect(
        trendFailure.failures.some((msg) =>
          msg.includes("Faithfulness regressed"),
        ),
      ).toBe(true);
      expect(
        trendFailure.failures.some((msg) =>
          msg.includes("Citation validity regressed"),
        ),
      ).toBe(true);
      expect(
        trendFailure.failures.some((msg) =>
          msg.includes("Refusal precision regressed"),
        ),
      ).toBe(true);
    });
  });
});
