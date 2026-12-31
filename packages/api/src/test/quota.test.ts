/**
 * Issue #71: plan conversation quota (50 / 500 / 2,000), the 14-day trial and
 * the member limit.
 */
import { afterAll, describe, expect, it } from "vitest";

import {
  getOrganizationMembershipLimit,
  startWorkspaceTrial,
} from "@workspace/auth/server";
import {
  BillingPlan,
  PLAN_ENTITLEMENTS,
  TRIAL_PLAN,
  trialEndsAtFrom,
} from "@workspace/billing";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  conversation,
  member,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  checkWorkspaceChatQuota,
  CONVERSATION_QUOTA_NOTICE,
  getMonthlyMessageQuota,
  QUOTA_EXCEEDED_NOTICE,
  resolveWorkspaceEntitlements,
  TRIAL_ENDED_NOTICE,
} from "../modules/billing/entitlements";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const now = new Date("2030-06-15T12:00:00.000Z");
const thisMonth = new Date("2030-06-10T08:00:00.000Z");
const lastMonth = new Date("2030-05-20T08:00:00.000Z");
/** High enough that only the conversation quota can block. */
const MANY_MESSAGES = 1_000_000;
const workspaces: string[] = [];

const FREE_CONVERSATIONS =
  PLAN_ENTITLEMENTS[BillingPlan.FREE].maxMonthlyConversations;

async function createWorkspace(trialEndsAt: Date | null) {
  const id = `quota-${RUN_ID}-${workspaces.length}`;
  workspaces.push(id);
  await db.insert(organization).values({
    id,
    name: "Quota",
    slug: id,
    createdAt: new Date(),
    trialEndsAt,
  });
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: id, name: "Bot", slug: `q-${id}` })
    .returning();
  return { id, agentId: bot!.id };
}

/** `count` conversations, each with one agent reply at `at`. */
async function answeredConversations(
  ws: { id: string; agentId: string },
  count: number,
  at = thisMonth,
  metadata: Record<string, unknown> | null = { creditMultiplier: 1 },
) {
  const threads = await db
    .insert(conversation)
    .values(
      Array.from({ length: count }, (_, i) => ({
        workspaceId: ws.id,
        agentId: ws.agentId,
        visitorId: `v-${ws.id}-${at.getTime()}-${i}`,
        channel: "widget" as const,
      })),
    )
    .returning({ id: conversation.id });
  await db.insert(message).values(
    threads.map((thread) => ({
      conversationId: thread.id,
      senderType: "agent" as const,
      content: "answer",
      metadata,
      createdAt: at,
    })),
  );
  return threads.map((thread) => thread.id);
}

const trialEndsAtOf = async (id: string) =>
  (
    await db
      .select({ trialEndsAt: organization.trialEndsAt })
      .from(organization)
      .where(eq(organization.id, id))
  )[0]?.trialEndsAt;

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, workspaces));
});

describe("Issue #71: monthly conversation quota", () => {
  it("blocks a new conversation once the plan's conversations are used", async () => {
    const ws = await createWorkspace(null);
    const [first] = await answeredConversations(ws, FREE_CONVERSATIONS);
    // Last month's, quota-notice and static-reply (out-of-hours, handoff)
    // conversations do not count: only model replies do.
    await answeredConversations(ws, 3, lastMonth);
    await answeredConversations(ws, 3, thisMonth, { quotaExceeded: true });
    await answeredConversations(ws, 3, thisMonth, { replyTo: "m1" });
    await answeredConversations(ws, 3, thisMonth, null);

    const fresh = await checkWorkspaceChatQuota(
      ws.id,
      MANY_MESSAGES,
      now,
      crypto.randomUUID(),
    );
    expect(fresh).toMatchObject({
      allowed: false,
      conversationsUsed: FREE_CONVERSATIONS,
      conversationLimit: FREE_CONVERSATIONS,
      notice: CONVERSATION_QUOTA_NOTICE,
    });

    // A conversation already answered this month goes on.
    const ongoing = await checkWorkspaceChatQuota(
      ws.id,
      MANY_MESSAGES,
      now,
      first,
    );
    expect(ongoing.allowed).toBe(true);
  });

  it("tells Home which replies are paused: none, new conversations, all (#1129)", async () => {
    const ws = await createWorkspace(null);
    const pausedNow = async () =>
      (await getMonthlyMessageQuota(ws.id, now)).paused;

    expect(await pausedNow()).toBeNull();
    // Close to the limit: still answering.
    const [first] = await answeredConversations(ws, FREE_CONVERSATIONS - 1);
    expect(await pausedNow()).toBeNull();
    await answeredConversations(ws, 1);
    expect(await getMonthlyMessageQuota(ws.id, now)).toMatchObject({
      paused: "new",
      resetsAt: new Date("2030-07-01T00:00:00.000Z"),
    });

    // Used-up credits stop the conversations already answered too.
    await db.insert(message).values({
      conversationId: first!,
      senderType: "agent",
      content: "answer",
      metadata: {
        creditMultiplier:
          PLAN_ENTITLEMENTS[BillingPlan.FREE].maxMonthlyMessages,
      },
      createdAt: thisMonth,
    });
    expect(await pausedNow()).toBe("all");
  });

  it("allows new conversations below the quota", async () => {
    const ws = await createWorkspace(null);
    await answeredConversations(ws, FREE_CONVERSATIONS - 1);
    const quota = await checkWorkspaceChatQuota(ws.id, MANY_MESSAGES, now);
    expect(quota).toMatchObject({
      allowed: true,
      conversationsUsed: FREE_CONVERSATIONS - 1,
      notice: QUOTA_EXCEEDED_NOTICE,
    });
  });
});

describe("Issue #71: 14-day trial", () => {
  it("gives the trial plan's limits while the trial runs", async () => {
    const ws = await createWorkspace(new Date(now.getTime() + 60_000));
    const { plan, limits, trial } = await resolveWorkspaceEntitlements(
      ws.id,
      now,
    );
    expect(plan).toBe(BillingPlan.FREE);
    expect(limits).toEqual(PLAN_ENTITLEMENTS[TRIAL_PLAN]);
    expect(trial?.isActive).toBe(true);

    await answeredConversations(ws, FREE_CONVERSATIONS);
    expect((await checkWorkspaceChatQuota(ws.id, undefined, now)).allowed).toBe(
      true,
    );
  });

  it("blocks chat with an upgrade notice once the trial ended", async () => {
    const ws = await createWorkspace(new Date(now.getTime() - 60_000));
    const { limits, trial } = await resolveWorkspaceEntitlements(ws.id, now);
    expect(limits).toEqual(PLAN_ENTITLEMENTS[BillingPlan.FREE]);
    expect(trial?.isActive).toBe(false);

    await answeredConversations(ws, FREE_CONVERSATIONS);
    const quota = await checkWorkspaceChatQuota(ws.id, undefined, now);
    expect(quota).toMatchObject({
      allowed: false,
      notice: TRIAL_ENDED_NOTICE,
    });
    expect(quota.notice).toMatch(/upgrade/i);
  });

  it("starts one trial per owner when workspaces are created", async () => {
    const userId = `quota-user-${RUN_ID}`;
    await db.insert(user).values({
      id: userId,
      name: "Owner",
      email: `${userId}@example.com`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const own = async () => {
      const ws = await createWorkspace(null);
      await db.insert(member).values({
        id: `m-${ws.id}`,
        organizationId: ws.id,
        userId,
        role: "owner",
        createdAt: new Date(),
      });
      return ws;
    };

    try {
      const first = await own();
      const createdAt = new Date("2030-06-01T00:00:00.000Z");
      await startWorkspaceTrial(first.id, createdAt, userId);
      expect(await trialEndsAtOf(first.id)).toEqual(trialEndsAtFrom(createdAt));

      // A second workspace of the same owner gets no new trial.
      const second = await own();
      await startWorkspaceTrial(second.id, createdAt, userId);
      expect(await trialEndsAtOf(second.id)).toBeNull();

      // Deleting the trial workspaces does not unlock a fresh trial.
      await db
        .delete(organization)
        .where(inArray(organization.id, [first.id, second.id]));
      const third = await own();
      await startWorkspaceTrial(third.id, createdAt, userId);
      expect(await trialEndsAtOf(third.id)).toBeNull();
    } finally {
      await db.delete(user).where(eq(user.id, userId));
    }
  });
});

describe("Issue #71: quota details", () => {
  it("reports conversations used, their limit and the trial end", async () => {
    const endsAt = new Date(Date.now() + 86_400_000);
    const ws = await createWorkspace(endsAt);
    await answeredConversations(ws, 2, new Date());
    const quota = await checkWorkspaceChatQuota(ws.id);
    expect(quota).toMatchObject({
      conversationsUsed: 2,
      conversationLimit: PLAN_ENTITLEMENTS[TRIAL_PLAN].maxMonthlyConversations,
      trialEndsAt: endsAt.toISOString(),
    });
  });
});

describe("Issue #71: member limit", () => {
  it("follows the plan, or the trial plan while the trial runs", async () => {
    const free = await createWorkspace(null);
    expect(await getOrganizationMembershipLimit(free.id)).toBe(
      PLAN_ENTITLEMENTS[BillingPlan.FREE].maxMembers,
    );
    const trial = await createWorkspace(new Date(Date.now() + 86_400_000));
    expect(await getOrganizationMembershipLimit(trial.id)).toBe(
      PLAN_ENTITLEMENTS[TRIAL_PLAN].maxMembers,
    );
  });
});
