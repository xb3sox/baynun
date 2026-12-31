/**
 * Issue #415: the monthly AI quota counts credits, not messages. Each agent
 * reply weighs its `metadata.creditMultiplier` (written per reply by the
 * model gateway); replies without one (legacy, static notices) count 1.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eq, inArray } from "@workspace/db";
import {
  agent,
  conversation,
  message,
  messageCredit,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { countActiveCredits } from "../modules/billing/credits";
import {
  checkWorkspaceChatQuota,
  countMonthlyAgentCredits,
  getMonthlyMessageQuota,
  getWorkspaceQuotaUsage,
} from "../modules/billing/entitlements";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const workspaceId = `credit-quota-${RUN_ID}`;
const now = new Date("2030-06-15T12:00:00.000Z");
const thisMonth = new Date("2030-06-10T08:00:00.000Z");
const lastMonth = new Date("2030-05-31T23:59:59.999Z");

describe("Issue #415: credit-weighted monthly AI quota", () => {
  beforeAll(async () => {
    await db.insert(organization).values({
      id: workspaceId,
      name: "Credit quota",
      slug: workspaceId,
      createdAt: new Date(),
    });
    const [bot] = await db
      .insert(agent)
      .values({ workspaceId, name: "Bot", slug: `cq-${RUN_ID}` })
      .returning();
    const [thread] = await db
      .insert(conversation)
      .values({
        workspaceId,
        agentId: bot!.id,
        visitorId: `v-${RUN_ID}`,
        channel: "widget",
      })
      .returning();
    const conversationId = thread!.id;
    const reply = (
      metadata: Record<string, unknown> | null,
      createdAt = thisMonth,
    ) => ({
      conversationId,
      senderType: "agent" as const,
      content: "answer",
      metadata,
      createdAt,
    });
    await db.insert(message).values([
      // gpt-4o reply: 17 credits.
      reply({ model: "gpt-4o", creditMultiplier: 17 }),
      // gpt-4o-mini reply: 1 credit.
      reply({ model: "gpt-4o-mini", creditMultiplier: 1 }),
      // Legacy replies with no multiplier: 1 each.
      reply(null),
      reply({ citations: [] }),
      // A malformed multiplier is not trusted: 1.
      reply({ creditMultiplier: "999" }),
      // Stored quota-exceeded notices are not AI replies: 0 (#341).
      reply({ quotaExceeded: true, creditMultiplier: 17 }),
      // Visitor messages never count.
      { ...reply({ creditMultiplier: 17 }), senderType: "visitor" as const },
      // Last month's replies do not count this month.
      reply({ creditMultiplier: 17 }, lastMonth),
    ]);
  }, 30_000);

  afterAll(async () => {
    await db
      .delete(messageCredit)
      .where(
        inArray(messageCredit.workspaceId, [
          workspaceId,
          `other-${workspaceId}`,
        ]),
      );
    await db.delete(organization).where(eq(organization.id, workspaceId));
  });

  it("sums each reply's credit multiplier, legacy replies counting 1", async () => {
    expect(await countMonthlyAgentCredits(workspaceId, now)).toBe(17 + 1 + 3);
  });

  it("only counts replies from the current UTC month", async () => {
    expect(
      await countMonthlyAgentCredits(
        workspaceId,
        new Date("2030-05-20T00:00:00.000Z"),
      ),
    ).toBe(17);
    expect(
      await countMonthlyAgentCredits(
        workspaceId,
        new Date("2030-07-01T00:00:00.000Z"),
      ),
    ).toBe(0);
  });

  it("blocks chat once credits, not message count, reach the limit", async () => {
    const usage = await getWorkspaceQuotaUsage(workspaceId, now);
    expect(usage.monthlyMessagesUsed).toBe(21);
    // 5 replies this month but 21 credits: a 20-credit limit is exceeded.
    const blocked = await checkWorkspaceChatQuota(workspaceId, 20, now);
    expect(blocked).toMatchObject({ allowed: false, used: 21, limit: 20 });
    const allowed = await checkWorkspaceChatQuota(workspaceId, 22, now);
    expect(allowed).toMatchObject({ allowed: true, used: 21 });
  });

  describe("Issue #412: purchased credits extend the monthly allowance", () => {
    let seq = 0;
    const grant = (
      values: Partial<typeof messageCredit.$inferInsert> & { credits: number },
    ) =>
      db.insert(messageCredit).values({
        workspaceId,
        variantId: "topup-1000",
        provider: "test",
        providerPaymentId: `pay-${RUN_ID}-${seq++}`,
        grantedAt: thisMonth,
        expiresAt: new Date("2030-07-01T00:00:00.000Z"),
        ...values,
      });

    beforeAll(async () => {
      // Counted: unexpired, unrevoked, granted before `now`.
      await grant({ credits: 5 });
      // Not counted: expired, revoked, granted after `now`, other workspace.
      await grant({
        credits: 1_000,
        grantedAt: lastMonth,
        expiresAt: new Date("2030-06-01T00:00:00.000Z"),
      });
      await grant({ credits: 1_000, revokedAt: thisMonth });
      await grant({
        credits: 1_000,
        grantedAt: new Date("2030-06-20T00:00:00.000Z"),
      });
      await grant({ credits: 1_000, workspaceId: `other-${workspaceId}` });
    });

    it("allows turns while plan limit + unexpired credits remain", async () => {
      // 21 credits used: a 20 plan limit alone is exceeded, +5 credits is not.
      expect(await checkWorkspaceChatQuota(workspaceId, 20, now)).toMatchObject(
        {
          allowed: true,
          used: 21,
          planLimit: 20,
          credits: 5,
          limit: 25,
        },
      );
      // Credits are spent after the plan allowance: once both are used up,
      // the turn is blocked again.
      expect(await checkWorkspaceChatQuota(workspaceId, 16, now)).toMatchObject(
        { allowed: false, limit: 21 },
      );
    });

    it("shows the same quota it enforces, credits included", async () => {
      // Home reads this: it must match `checkWorkspaceChatQuota` (free plan).
      const enforced = await checkWorkspaceChatQuota(
        workspaceId,
        undefined,
        now,
      );
      expect(await getMonthlyMessageQuota(workspaceId, now)).toEqual({
        used: enforced.used,
        limit: enforced.limit,
        planLimit: enforced.planLimit,
        credits: 5,
        paused: null,
        resetsAt: new Date("2030-07-01T00:00:00.000Z"),
      });
      expect(enforced.limit).toBe(enforced.planLimit + 5);
    });

    it("counts only this workspace's unexpired, unrevoked grants", async () => {
      expect(await countActiveCredits(workspaceId, now)).toBe(5);
      // Credits expire at the end of the UTC month they were bought in.
      expect(
        await countActiveCredits(
          workspaceId,
          new Date("2030-07-01T00:00:00.000Z"),
        ),
      ).toBe(0);
    });
  });
});
