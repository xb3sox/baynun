import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { BillingPlan } from "@workspace/billing";
import { and, desc, eq, inArray, sql } from "@workspace/db";
import {
  aiCostEvent,
  auditEvent,
  conversation,
  dataSource,
  documentChunk,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  evaluateBusinessHours,
  interpolatePromptVariables,
} from "../modules/chat/service";
import { retrieveWorkspaceChunks } from "../modules/retrieval/retrieval-service";
import { drainIngestionJobs } from "./knowledge-worker";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

// Scheduled re-sync is premium or higher: these workspaces are on premium.
const premiumWorkspaceIds = new Set<string>();

vi.mock("@workspace/billing/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/billing/server")>();
  return {
    ...actual,
    getCustomersWithPurchasesByReferenceId: async (workspaceId: string) =>
      premiumWorkspaceIds.has(workspaceId)
        ? [{ entitlements: [{ id: BillingPlan.STARTER, active: true }] }]
        : actual.getCustomersWithPurchasesByReferenceId(workspaceId),
  };
});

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
  const cookie = signInRes.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  return { userId: signUp.user.id, cookie };
}

describe("Phase 2 Slice 2: Onboarding, Resync, Business Hours, Triage, Leads, Feedback, Analytics & Release Gate", () => {
  let ownerCookie = "";
  let outsiderCookie = "";
  let orgId = "";
  let orgName = "";
  let agentId = "";
  let firstSourceId = "";

  beforeAll(async () => {
    const owner = await signUpAndGetCookie(
      `p2s2-owner-${RUN_ID}@example.com`,
      "Slice2 Owner",
    );
    ownerCookie = owner.cookie;

    const outsider = await signUpAndGetCookie(
      `p2s2-outsider-${RUN_ID}@example.com`,
      "Slice2 Outsider",
    );
    outsiderCookie = outsider.cookie;

    orgName = `Acme Cloud ${RUN_ID}`;
    const org = await auth.api.createOrganization({
      body: {
        name: orgName,
        slug: `p2s2-org-${RUN_ID}`,
        userId: owner.userId,
      },
    });
    if (!org) {
      throw new Error("Failed to create test organization");
    }
    orgId = org.id;
    premiumWorkspaceIds.add(orgId);
    createdOrgIds.push(orgId);
    // Dropping the premium mock must leave the free plan: no trial (#71).
    await db
      .update(organization)
      .set({ trialEndsAt: null })
      .where(eq(organization.id, orgId));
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

  it("P2-18: onboarding wizard creates agent, ingests knowledge, and returns grounded answer with TTFA", async () => {
    const outsiderRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/onboarding`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: outsiderCookie,
        },
        body: JSON.stringify({
          name: "Blocked Bot",
          slug: `blocked-${RUN_ID}`,
          sourceName: "policy.txt",
          sourceContent: "Refunds are processed within 5 business days.",
          testQuestion: "How fast are refunds processed?",
        }),
      },
    );
    expect(outsiderRes.status).toBe(403);

    const badVarOnboardRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/onboarding`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "Bad Var Agent",
          slug: `bad-var-${RUN_ID}`,
          systemPrompt: "Hello from {unknown_onboarding_var}.",
          sourceName: "policy.txt",
          sourceContent: "Refunds are processed within 5 business days.",
          testQuestion: "How fast are refunds processed?",
        }),
      },
    );
    expect(badVarOnboardRes.status).toBe(422);

    const onboardRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/onboarding`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "Support Onboarding Agent",
          slug: `onboarded-${RUN_ID}`,
          description: "Created via onboarding wizard",
          systemPrompt:
            "You represent {company_name} ({tier_label}). Answer strictly from sources.",
          promptVariables: { tier_label: "Enterprise VIP" },
          sourceName: "warranty-policy.txt",
          sourceContent:
            "Hardware devices include a 24-month replacement warranty with free courier pickup.",
          testQuestion: "What warranty do hardware devices include?",
        }),
      },
    );
    expect(onboardRes.status).toBe(201);

    const payload = z
      .object({
        agent: z.object({ id: z.string(), slug: z.string() }),
        version: z.object({ id: z.string(), versionNumber: z.number() }),
        ingestion: z.object({
          sourceId: z.string(),
          status: z.string(),
          totalChunks: z.number(),
        }),
        testTurn: z.object({
          question: z.string(),
          answer: z.string(),
          retrievedChunks: z.number(),
          grounded: z.boolean(),
        }),
        timeToFirstAnswerMs: z.number(),
      })
      .parse(await onboardRes.json());

    expect(payload.ingestion.status).toBe("ready");
    expect(payload.ingestion.totalChunks).toBeGreaterThanOrEqual(1);
    expect(payload.testTurn.grounded).toBe(true);
    expect(payload.testTurn.retrievedChunks).toBeGreaterThanOrEqual(1);
    expect(payload.testTurn.answer).toContain("24-month replacement warranty");
    expect(payload.timeToFirstAnswerMs).toBeGreaterThan(0);
    expect(payload.timeToFirstAnswerMs).toBeLessThan(300_000);

    agentId = payload.agent.id;
    firstSourceId = payload.ingestion.sourceId;

    const zeroAnalyticsRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/analytics`,
      { headers: { origin: ORIGIN, cookie: ownerCookie } },
    );
    expect(zeroAnalyticsRes.status).toBe(200);
    const zeroAnalyticsBody = z
      .object({
        analytics: z.object({
          totalConversations: z.number(),
          resolutionRate: z.number().nullable(),
          totalEstimatedCostUsd: z.number(),
        }),
      })
      .parse(await zeroAnalyticsRes.json());
    expect(zeroAnalyticsBody.analytics.totalConversations).toBe(0);
    expect(zeroAnalyticsBody.analytics.resolutionRate).toBeNull();
    expect(zeroAnalyticsBody.analytics.totalEstimatedCostUsd).toBeGreaterThan(
      0,
    );

    const outsiderAnalyticsRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/analytics`,
      { headers: { origin: ORIGIN, cookie: outsiderCookie } },
    );
    expect(outsiderAnalyticsRes.status).toBe(403);
  }, 30_000);

  it("P2-04: updates sync schedule, skips unchanged content hash, re-indexes changes, and purges stale chunks", async () => {
    const outsiderScheduleRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/${firstSourceId}/schedule`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: outsiderCookie,
        },
        body: JSON.stringify({ syncSchedule: "daily" }),
      },
    );
    expect(outsiderScheduleRes.status).toBe(403);
    const scheduleRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/${firstSourceId}/schedule`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({ syncSchedule: "daily" }),
      },
    );
    expect(scheduleRes.status).toBe(200);
    const scheduleBody = z
      .object({ source: z.object({ syncSchedule: z.string().nullable() }) })
      .parse(await scheduleRes.json());
    expect(scheduleBody.source.syncSchedule).toBe("daily");

    // The list shows a next refresh only while the plan runs schedules.
    const crawlSourceId = `p2s2_crawl_${RUN_ID}`;
    await db.insert(dataSource).values({
      id: crawlSourceId,
      workspaceId: orgId,
      agentId,
      type: "url",
      name: "https://docs.example.com",
      status: "ready",
      contentHash: `p2s2_crawl_${RUN_ID}`,
      syncSchedule: "daily",
      metadata: { seedUrl: "https://docs.example.com/" },
    });
    const listNextSyncAt = async () => {
      const res = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources`,
        { headers: { origin: ORIGIN, cookie: ownerCookie } },
      );
      expect(res.status).toBe(200);
      const body = z
        .object({
          sources: z.array(
            z.object({ id: z.string(), nextSyncAt: z.string().nullable() }),
          ),
        })
        .parse(await res.json());
      return body.sources.find((s) => s.id === crawlSourceId)?.nextSyncAt;
    };
    try {
      expect(await listNextSyncAt()).toEqual(expect.any(String));
      premiumWorkspaceIds.delete(orgId);
      expect(await listNextSyncAt()).toBeNull();
    } finally {
      premiumWorkspaceIds.add(orgId);
      await db.delete(dataSource).where(eq(dataSource.id, crawlSourceId));
    }

    const unchangedRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/${firstSourceId}/resync`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          content:
            "Hardware devices include a 24-month replacement warranty with free courier pickup.",
        }),
      },
    );
    expect(unchangedRes.status).toBe(200);
    const unchangedBody = z
      .object({ unchanged: z.boolean().optional(), status: z.string() })
      .parse(await unchangedRes.json());
    expect(unchangedBody.unchanged).toBe(true);

    // #623 (Codex on #925): the same text after the chunk-context flag
    // flips is re-indexed in the new mode, not answered as unchanged.
    const resyncSame = () =>
      appRouter.request(
        `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/${firstSourceId}/resync`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerCookie,
          },
          body: JSON.stringify({
            content:
              "Hardware devices include a 24-month replacement warranty with free courier pickup.",
          }),
        },
      );
    vi.stubEnv("KNOWLEDGE_CHUNK_CONTEXT", "true");
    try {
      const flippedRes = await resyncSame();
      expect(flippedRes.status).toBe(202);
      const [contextual] = await drainIngestionJobs(orgId);
      expect(contextual?.status).toBe("ready");
      const [marked] = await db
        .select({ metadata: dataSource.metadata })
        .from(dataSource)
        .where(eq(dataSource.id, firstSourceId));
      expect(marked?.metadata).toMatchObject({ chunkContext: true });
      // Same text, same mode: unchanged again.
      const sameModeRes = await resyncSame();
      expect(sameModeRes.status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
    // Flag off again: back to bare vectors.
    const offRes = await resyncSame();
    expect(offRes.status).toBe(202);
    await drainIngestionJobs(orgId);

    const updatedRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/${firstSourceId}/resync`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          content:
            "Hardware devices include a 36-month extended replacement warranty with next-day courier pickup.",
        }),
      },
    );
    // Changed text is queued (202); the worker re-indexes it.
    expect(updatedRes.status).toBe(202);
    const updatedBody = z
      .object({
        unchanged: z.boolean().optional(),
        status: z.literal("queued"),
        jobId: z.string(),
      })
      .parse(await updatedRes.json());
    expect(updatedBody.unchanged).toBe(false);
    const [reindexed] = await drainIngestionJobs(orgId);
    expect(reindexed?.status).toBe("ready");
    expect(reindexed?.totalChunks).toBeGreaterThanOrEqual(1);

    const updatedSourceChunks = await db
      .select({ content: documentChunk.content })
      .from(documentChunk)
      .where(
        and(
          eq(documentChunk.workspaceId, orgId),
          eq(documentChunk.sourceId, firstSourceId),
        ),
      );
    expect(
      updatedSourceChunks.some((c) => c.content.includes("36-month")),
    ).toBe(true);
    expect(
      updatedSourceChunks.some((c) => c.content.includes("24-month")),
    ).toBe(false);

    const purgeableRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/inline`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          name: "temp-promo.txt",
          type: "text",
          contentType: "text/plain",
          content:
            "Temporary spring flash coupon code ZEBRA99 gives 10 percent discount.",
          syncSchedule: "hourly",
        }),
      },
    );
    expect(purgeableRes.status).toBe(202);
    const purgeableBody = z
      .object({ sourceId: z.string(), status: z.string() })
      .parse(await purgeableRes.json());
    expect(await drainIngestionJobs(orgId)).toMatchObject([
      { sourceId: purgeableBody.sourceId, status: "ready" },
    ]);

    const purgeRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/sources/${purgeableBody.sourceId}/resync`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({ purged: true }),
      },
    );
    expect(purgeRes.status).toBe(200);
    const purgeBody = z
      .object({ purged: z.boolean(), totalChunks: z.number() })
      .parse(await purgeRes.json());
    expect(purgeBody.purged).toBe(true);
    expect(purgeBody.totalChunks).toBe(0);

    const remainingChunks = await db
      .select({ id: documentChunk.id })
      .from(documentChunk)
      .where(
        and(
          eq(documentChunk.workspaceId, orgId),
          eq(documentChunk.sourceId, purgeableBody.sourceId),
        ),
      );
    expect(remainingChunks).toHaveLength(0);

    const postPurgeRetrieval = await retrieveWorkspaceChunks({
      workspaceId: orgId,
      agentId,
      query: "ZEBRA99 flash coupon discount",
    });
    expect(
      postPurgeRetrieval.chunks.some((c) => c.content.includes("ZEBRA99")),
    ).toBe(false);
  }, 30_000);

  it("P2-16: enforces business hours, interpolates prompt variables, and rejects unknown variables at publish", async () => {
    const interpolated = interpolatePromptVariables(
      "Welcome to {company_name} on {tier_label}.",
      { company_name: orgName, tier_label: "VIP Gold" },
    );
    expect(interpolated).toBe(`Welcome to ${orgName} on VIP Gold.`);

    const outsideCheck = evaluateBusinessHours(
      {
        enabled: true,
        timezone: "UTC",
        schedule: [{ dayOfWeek: 1, startTime: "09:00", endTime: "17:00" }],
        outOfHoursMessage: "Closed until Monday 09:00 UTC.",
      },
      new Date("2026-11-15T12:00:00.000Z"), // Sunday UTC
    );
    expect(outsideCheck.isOpen).toBe(false);
    expect(outsideCheck.outOfHoursMessage).toBe(
      "Closed until Monday 09:00 UTC.",
    );

    const badPromptRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          systemPrompt:
            "Hello from {company_name} with {undefined_custom_var}.",
        }),
      },
    );
    expect(badPromptRes.status).toBe(200);

    const rejectedPublishRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/releases`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({ changelog: "Should fail unknown var" }),
      },
    );
    expect(rejectedPublishRes.status).toBe(422);

    const otherDay = (new Date().getUTCDay() + 1) % 7;
    const setClosedRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          systemPrompt:
            "You represent {company_name} ({tier_label}). Answer strictly from sources.",
          promptVariables: { tier_label: "Enterprise VIP" },
          businessHours: {
            enabled: true,
            timezone: "UTC",
            schedule: [
              { dayOfWeek: otherDay, startTime: "00:00", endTime: "23:59" },
            ],
            outOfHoursMessage:
              "We are offline right now. Please leave your email.",
          },
        }),
      },
    );
    expect(setClosedRes.status).toBe(200);

    const publishRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/releases`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({ changelog: "Initial published release" }),
      },
    );
    expect(publishRes.status).toBe(201);

    const closedChatRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          messages: [
            { role: "user", content: "What warranty do devices include?" },
          ],
        }),
      },
    );
    expect(closedChatRes.status).toBe(200);
    expect(closedChatRes.headers.get("X-Out-Of-Hours")).toBe("true");
    const closedText = await closedChatRes.text();
    expect(closedText).toContain(
      "We are offline right now. Please leave your email.",
    );

    const invalidTzRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          businessHours: {
            enabled: true,
            timezone: "Invalid/NonExistent_Zone",
            schedule: [{ dayOfWeek: 1, startTime: "09:00", endTime: "17:00" }],
          },
        }),
      },
    );
    expect(invalidTzRes.status).toBe(422);

    const todayDay = new Date().getUTCDay();
    const openRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          businessHours: {
            enabled: true,
            timezone: "UTC",
            schedule: [
              { dayOfWeek: todayDay, startTime: "00:00", endTime: "24:00" },
            ],
            outOfHoursMessage:
              "We are offline right now. Please leave your email.",
          },
        }),
      },
    );
    expect(openRes.status).toBe(200);
  }, 30_000);

  it("P2-15: auto-captures unresolved inquiries on refusal and resolves them via one-click Q&A ingestion", async () => {
    const unknownQuestion =
      "What is the Saturn Mars orbital courier surcharge?";

    for (let i = 0; i < 2; i++) {
      const refusalRes = await appRouter.request(
        `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/chat/stream`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie: ownerCookie,
          },
          body: JSON.stringify({
            messages: [{ role: "user", content: unknownQuestion }],
          }),
        },
      );
      expect(refusalRes.status).toBe(200);
      expect(refusalRes.headers.get("X-Refusal")).toBe("true");
      await refusalRes.text();
    }

    const listInqRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/inquiries?status=open`,
      {
        headers: { origin: ORIGIN, cookie: ownerCookie },
      },
    );
    expect(listInqRes.status).toBe(200);
    const listInqBody = z
      .object({
        inquiries: z.array(
          z.object({
            id: z.string(),
            sampleQuestion: z.string(),
            occurrenceCount: z.number(),
            status: z.string(),
          }),
        ),
      })
      .parse(await listInqRes.json());

    const matchedInquiry = listInqBody.inquiries.find((i) =>
      i.sampleQuestion.includes("Saturn Mars orbital"),
    );
    expect(matchedInquiry).toBeDefined();
    expect(matchedInquiry?.occurrenceCount).toBe(2);

    const resolveRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/inquiries/${matchedInquiry?.id}/resolve-qa`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          answer:
            "The Saturn Mars orbital courier surcharge is $420 per pallet with insured telemetry.",
        }),
      },
    );
    expect(resolveRes.status).toBe(201);
    const resolveBody = z
      .object({
        inquiry: z.object({
          status: z.string(),
          resolvedSourceId: z.string().nullable(),
        }),
        sourceId: z.string(),
      })
      .parse(await resolveRes.json());
    expect(resolveBody.inquiry.status).toBe("resolved");
    expect(resolveBody.inquiry.resolvedSourceId).toBe(resolveBody.sourceId);

    const answeredRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: unknownQuestion }],
        }),
      },
    );
    expect(answeredRes.status).toBe(200);
    expect(answeredRes.headers.get("X-Refusal")).toBeNull();
    const answeredText = await answeredRes.text();
    expect(answeredText).toContain("$420 per pallet");
  }, 30_000);

  it("P2-14 & P2-19 & P2-22: captures leads (PII-safe audit), stores message feedback, reconciles analytics cost < 1%, and enforces regression gate on publish", async () => {
    const widgetRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
        },
        body: JSON.stringify({
          messages: [
            {
              role: "user",
              content: "What warranty do hardware devices include?",
            },
          ],
        }),
      },
    );
    expect(widgetRes.status).toBe(200);
    const convId = widgetRes.headers.get("X-Conversation-Id") ?? "";
    const visitorToken = widgetRes.headers.get("X-Visitor-Token") ?? "";
    expect(convId.length).toBeGreaterThan(0);
    expect(visitorToken.length).toBeGreaterThan(0);
    await widgetRes.text();

    const unauthLeadRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${convId}/leads`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-visitor-token": "invalid.token",
        },
        body: JSON.stringify({
          email: "buyer@acme.test",
          name: "Alice Buyer",
        }),
      },
    );
    expect(unauthLeadRes.status).toBe(401);

    const leadRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${convId}/leads`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "user-agent": "Visitor browser",
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          email: "buyer@acme.test",
          name: "Alice Buyer",
          phone: "+1-555-0199",
          company: "Acme Logistics",
        }),
      },
    );
    expect(leadRes.status).toBe(201);
    const leadBody = z
      .object({ lead: z.object({ id: z.string(), email: z.string() }) })
      .parse(await leadRes.json());
    expect(leadBody.lead.email).toBe("buyer@acme.test");

    const [convRow] = await db
      .select({ leadCaptured: conversation.leadCaptured })
      .from(conversation)
      .where(eq(conversation.id, convId))
      .limit(1);
    expect(convRow?.leadCaptured).toBe(true);

    const [leadAudit] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.action, "lead.captured"),
          eq(auditEvent.resourceId, leadBody.lead.id),
        ),
      )
      .limit(1);
    expect(leadAudit).toBeDefined();
    const auditDiffText = JSON.stringify(leadAudit?.diff ?? {});
    expect(auditDiffText).not.toContain("buyer@acme.test");
    expect(auditDiffText).not.toContain("+1-555-0199");
    expect(auditDiffText).not.toContain("Alice Buyer");
    // The visitor's own device: the audit log outlives an erase (#1027).
    expect(leadAudit).toMatchObject({ ipAddress: null, userAgent: null });

    const [visitorMsg] = await db
      .select({ id: message.id })
      .from(message)
      .where(
        and(
          eq(message.conversationId, convId),
          eq(message.senderType, "visitor"),
        ),
      )
      .limit(1);
    if (visitorMsg) {
      const visitorFbRes = await appRouter.request(
        `${ORIGIN}/api/widget/${agentId}/conversations/${convId}/messages/${visitorMsg.id}/feedback`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            "x-visitor-token": visitorToken,
          },
          body: JSON.stringify({ rating: "down" }),
        },
      );
      expect(visitorFbRes.status).toBe(404);
    }

    const [agentMsg] = await db
      .select({ id: message.id })
      .from(message)
      .where(
        and(
          eq(message.conversationId, convId),
          eq(message.senderType, "agent"),
        ),
      )
      .orderBy(desc(message.createdAt))
      .limit(1);
    if (!agentMsg) {
      throw new Error("Expected assistant message for widget conversation");
    }

    const dupLeadRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${convId}/leads`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          email: "buyer@acme.test",
          name: "Alice Buyer Updated",
        }),
      },
    );
    expect(dupLeadRes.status).toBe(200);

    const fbRes = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${convId}/messages/${agentMsg.id}/feedback`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-visitor-token": visitorToken,
        },
        body: JSON.stringify({
          rating: "up",
          comment: "Accurate replacement warranty answer",
        }),
      },
    );
    expect(fbRes.status).toBe(200);

    const [leadsListRes, feedbackListRes] = await Promise.all([
      appRouter.request(
        `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/chat/leads`,
        { headers: { origin: ORIGIN, cookie: ownerCookie } },
      ),
      appRouter.request(
        `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/chat/feedback`,
        { headers: { origin: ORIGIN, cookie: ownerCookie } },
      ),
    ]);
    expect(leadsListRes.status).toBe(200);
    expect(feedbackListRes.status).toBe(200);

    const analyticsRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/analytics`,
      { headers: { origin: ORIGIN, cookie: ownerCookie } },
    );
    expect(analyticsRes.status).toBe(200);
    const analyticsBody = z
      .object({
        analytics: z.object({
          totalConversations: z.number(),
          totalAgentMessages: z.number(),
          avgLatencyMs: z.number(),
          p95LatencyMs: z.number(),
          totalEstimatedCostUsd: z.number(),
          totalLeads: z.number(),
          feedback: z.object({
            thumbsUp: z.number(),
            thumbsDown: z.number(),
            satisfactionRate: z.number().nullable(),
          }),
        }),
      })
      .parse(await analyticsRes.json());

    expect(analyticsBody.analytics.totalConversations).toBeGreaterThanOrEqual(
      2,
    );
    expect(analyticsBody.analytics.totalAgentMessages).toBeGreaterThanOrEqual(
      2,
    );
    expect(analyticsBody.analytics.p95LatencyMs).toBeGreaterThanOrEqual(
      analyticsBody.analytics.avgLatencyMs,
    );
    expect(analyticsBody.analytics.totalLeads).toBeGreaterThanOrEqual(1);
    expect(analyticsBody.analytics.feedback.thumbsUp).toBe(1);
    expect(analyticsBody.analytics.feedback.satisfactionRate).toBe(1);

    const [sqlCost] = await db
      .select({
        totalCost: sql<number>`COALESCE(SUM(${aiCostEvent.estimatedCostUsd}::numeric), 0)::float8`,
      })
      .from(aiCostEvent)
      .where(
        and(
          eq(aiCostEvent.workspaceId, orgId),
          eq(aiCostEvent.agentId, agentId),
        ),
      );
    const sqlCostNum = sqlCost?.totalCost ?? 0;
    expect(sqlCostNum).toBeGreaterThan(0);
    const diffRatio =
      Math.abs(analyticsBody.analytics.totalEstimatedCostUsd - sqlCostNum) /
      Math.max(sqlCostNum, 1e-9);
    expect(diffRatio).toBeLessThan(0.01);

    const patchVersionRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({ temperature: 0.15 }),
      },
    );
    expect(patchVersionRes.status).toBe(200);

    const failGateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/releases`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          changelog: "Should fail gate",
          evaluationSamples: [
            {
              question: "Unindexed Quantum Flux Question",
              expectedSubstring: "quantum-xyz-never-exists",
            },
          ],
        }),
      },
    );
    expect(failGateRes.status).toBe(422);

    const passGateRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/releases`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: ownerCookie,
        },
        body: JSON.stringify({
          changelog: "Release with verified evaluation gate",
          evaluationSamples: [
            {
              question: "What is the Saturn Mars orbital courier surcharge?",
              expectedSubstring: "$420 per pallet",
            },
          ],
        }),
      },
    );
    expect(passGateRes.status).toBe(201);
    const passGateBody = z
      .object({
        diff: z.object({
          previousVersionNumber: z.number().nullable(),
          currentVersionNumber: z.number(),
          temperatureChanged: z.boolean(),
        }),
        evaluation: z.object({
          groundingScore: z.number(),
          threshold: z.number(),
          passed: z.boolean(),
        }),
      })
      .parse(await passGateRes.json());

    expect(passGateBody.diff.temperatureChanged).toBe(true);
    expect(passGateBody.diff.previousVersionNumber).not.toBeNull();
    expect(passGateBody.diff.currentVersionNumber).toBeGreaterThan(
      passGateBody.diff.previousVersionNumber ?? 0,
    );
    expect(passGateBody.evaluation.groundingScore).toBeGreaterThanOrEqual(0.95);
    expect(passGateBody.evaluation.passed).toBe(true);
  }, 30_000);
});
