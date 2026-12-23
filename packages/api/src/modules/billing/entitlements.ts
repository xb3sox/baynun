import {
  BillingPlan,
  findTopUpPackById,
  getActivePlan,
  getPlanEntitlements,
  isSubscriptionActive,
  resolveEntitlements,
} from "@workspace/billing";
import {
  getCustomersWithPurchasesByReferenceId,
  getWorkspaceTrialEndsAt,
} from "@workspace/billing/server";
import {
  aliasedTable,
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  notExists,
  sql,
} from "@workspace/db";
import {
  agent,
  aiCostEvent,
  conversation,
  message,
  paymentAttempt,
  subscription,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { DEMO_WORKSPACE_ENTITLEMENTS, isDemoWorkspace } from "../demo/config";
import { countActiveCredits } from "./credits";
import { workspaceStorageBytes } from "./storage-usage";

export const QUOTA_EXCEEDED_NOTICE =
  "Monthly message limit reached for your current plan. Please upgrade your workspace plan to continue.";

export const CONVERSATION_QUOTA_NOTICE =
  "Monthly conversation limit reached for your current plan. Please upgrade your workspace plan to continue.";

export const TRIAL_ENDED_NOTICE =
  "Your 14-day trial has ended and the Free plan limit is reached. Please upgrade your workspace plan to continue.";

export interface WorkspaceQuotaUsage {
  agentsCount: number;
  /** AI credits used this UTC month (see `countMonthlyAgentCredits`). */
  monthlyMessagesUsed: number;
  storageBytesUsed: number;
}

export async function resolveWorkspaceEntitlements(
  workspaceId: string,
  now: Date = new Date(),
) {
  const [customers, trialEndsAt] = await Promise.all([
    getCustomersWithPurchasesByReferenceId(workspaceId),
    getWorkspaceTrialEndsAt(workspaceId),
  ]);
  const plan = getActivePlan(customers);
  const resolved = resolveEntitlements({ plan, trialEndsAt, now });
  // The shared demo workspace (#580) has fixed limits instead of a plan.
  if (isDemoWorkspace(workspaceId)) {
    return {
      plan,
      limits: DEMO_WORKSPACE_ENTITLEMENTS,
      trial: null,
      customers,
    };
  }
  return { plan, limits: resolved.limits, trial: resolved.trial, customers };
}

/**
 * What the billing screen tells the workspace about its paid period:
 * `active` (paid period running), `expired` (it ended on time), `refunded`
 * (a refund or void of its payment ended it early) or `none` (never paid).
 * Translated notice copy: `billing:notice.<status>` with `{{date}}`.
 * When it is not `active`, the free limits apply already; nothing is deleted.
 */
export type BillingStatus = "active" | "expired" | "refunded" | "none";

export interface WorkspaceBillingStatus {
  status: BillingStatus;
  /** ISO end of the current (or last) paid period, if it has one. */
  periodEndsAt: string | null;
}

type CustomerPurchases = Awaited<
  ReturnType<typeof getCustomersWithPurchasesByReferenceId>
>;

export async function resolveBillingStatus(
  customers: CustomerPurchases,
  plan: string,
): Promise<WorkspaceBillingStatus> {
  const subscriptions = customers.flatMap((c) => c.subscriptions);
  const latestEnd = (rows: typeof subscriptions) =>
    rows.reduce<(typeof subscriptions)[number] | null>(
      (latest, row) =>
        !latest || row.periodEndsAt > latest.periodEndsAt ? row : latest,
      null,
    );

  const current = latestEnd(subscriptions.filter(isSubscriptionActive));
  if (current) {
    return {
      status: "active",
      periodEndsAt: current.periodEndsAt.toISOString(),
    };
  }
  // A paid plan with no running subscription is a one-time purchase.
  if (plan !== BillingPlan.FREE) {
    return { status: "active", periodEndsAt: null };
  }

  // The newest purchase, by start: a cancelled one keeps its unused end date.
  const last = subscriptions.reduce<(typeof subscriptions)[number] | null>(
    (latest, row) =>
      !latest || row.periodStartsAt > latest.periodStartsAt ? row : latest,
    null,
  );
  if (!last) {
    // A refunded top-up pack (#412) is not a plan purchase.
    const refundedOrder = customers
      .flatMap((c) => c.orders)
      .some((o) => o.status === "refunded" && !findTopUpPackById(o.variantId));
    return { status: refundedOrder ? "refunded" : "none", periodEndsAt: null };
  }
  const [endedByRefund] = await db
    .select({ id: paymentAttempt.id })
    .from(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.subscriptionId, last.id),
        inArray(paymentAttempt.status, ["refunded", "voided"]),
      ),
    )
    .limit(1);
  return {
    status: endedByRefund ? "refunded" : "expired",
    periodEndsAt: last.periodEndsAt.toISOString(),
  };
}

const laterPeriod = aliasedTable(subscription, "later_period");

/** An issued renewal invoice the workspace has not paid yet. */
export interface WorkspaceRenewal {
  /** Hosted Moyasar page where the payer pays it. */
  url: string;
  /** Minor units. */
  amount: number;
  currency: string;
  /** ISO end of the period it renews (the next one starts there). */
  periodEndsAt: string;
}

/**
 * The open renewal invoice of the workspace, if any: issued by the renewal
 * pass for a period that is still running or lapsed unpaid (`past_due`),
 * not paid and not expired. Moyasar does not send API-created invoices, so
 * the billing page is where the customer gets this link.
 */
export async function getOpenRenewal(
  workspaceId: string,
): Promise<WorkspaceRenewal | null> {
  const [row] = await db
    .select({
      url: paymentAttempt.providerInvoiceUrl,
      amount: paymentAttempt.amount,
      currency: paymentAttempt.currency,
      periodEndsAt: subscription.periodEndsAt,
    })
    .from(paymentAttempt)
    .innerJoin(
      subscription,
      eq(subscription.id, paymentAttempt.renewsSubscriptionId),
    )
    .where(
      and(
        eq(paymentAttempt.referenceId, workspaceId),
        isNotNull(paymentAttempt.providerInvoiceUrl),
        inArray(paymentAttempt.status, ["pending", "failed", "rejected"]),
        isNull(paymentAttempt.expiredAt),
        inArray(subscription.status, ["active", "past_due"]),
        // A later period (an upgrade or a new purchase) replaced the renewed
        // one: paying this invoice would charge an overlapping period.
        notExists(
          db
            .select({ one: sql`1` })
            .from(laterPeriod)
            .where(
              and(
                eq(laterPeriod.customerId, subscription.customerId),
                inArray(laterPeriod.status, ["active", "trialing", "past_due"]),
                gt(laterPeriod.periodEndsAt, subscription.periodEndsAt),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(paymentAttempt.createdAt))
    .limit(1);
  if (!row?.url) return null;
  return {
    url: row.url,
    amount: row.amount,
    currency: row.currency,
    periodEndsAt: row.periodEndsAt.toISOString(),
  };
}

/**
 * A reply's weight against the monthly limit: its `creditMultiplier` (set
 * per reply from the model catalog), or 1 when it has none (legacy replies,
 * static notices) or the value is not a positive number.
 */
export const replyCredits = sql`CASE
  WHEN jsonb_typeof(${message.metadata}->'creditMultiplier') = 'number'
    AND (${message.metadata}->>'creditMultiplier')::numeric > 0
  THEN (${message.metadata}->>'creditMultiplier')::numeric
  ELSE 1
END`;

/**
 * Credits counted against the monthly limit: every agent message in the
 * workspace (all channels, playground included) this UTC calendar month,
 * each weighted by its credit multiplier, except stored quota-exceeded
 * notices, which are not AI replies.
 */
export async function countMonthlyAgentCredits(
  workspaceId: string,
  now: Date = new Date(),
): Promise<number> {
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const monthEnd = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  );
  const [row] = await db
    .select({
      credits: sql<number>`COALESCE(CEIL(SUM(${replyCredits})), 0)::int`,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(message.senderType, "agent"),
        gte(message.createdAt, monthStart),
        lt(message.createdAt, monthEnd),
        sql`(${message.metadata}->>'quotaExceeded') IS DISTINCT FROM 'true'`,
      ),
    );
  return row?.credits ?? 0;
}

/**
 * The monthly AI quota as enforced: credits used this month and the limit
 * (plan allowance + unexpired purchased credits). Reads
 * `checkWorkspaceChatQuota` so the shown and enforced quota cannot drift.
 */
export async function getMonthlyMessageQuota(
  workspaceId: string,
  now: Date = new Date(),
) {
  const { used, limit, planLimit, credits } = await checkWorkspaceChatQuota(
    workspaceId,
    undefined,
    now,
  );
  return { used, limit, planLimit, credits };
}

export async function getWorkspaceQuotaUsage(
  workspaceId: string,
  now: Date = new Date(),
): Promise<WorkspaceQuotaUsage> {
  const [[agentAgg], monthlyMessagesUsed, storageBytesUsed] = await Promise.all(
    [
      db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(agent)
        .where(eq(agent.workspaceId, workspaceId)),
      countMonthlyAgentCredits(workspaceId, now),
      workspaceStorageBytes(workspaceId),
    ],
  );

  return {
    agentsCount: agentAgg?.count ?? 0,
    monthlyMessagesUsed,
    storageBytesUsed,
  };
}

/**
 * Conversations the AI answered this UTC month (model replies), and
 * whether `conversationId` is one of them: the plan's conversation quota.
 */
export async function countMonthlyConversations(
  workspaceId: string,
  now: Date = new Date(),
  conversationId?: string,
): Promise<{ used: number; isCounted: boolean }> {
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const monthEnd = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  );
  const [row] = await db
    .select({
      used: sql<number>`COUNT(DISTINCT ${message.conversationId})::int`,
      isCounted: conversationId
        ? sql<boolean>`COALESCE(BOOL_OR(${message.conversationId} = ${conversationId}), false)`
        : sql<boolean>`false`,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(message.senderType, "agent"),
        gte(message.createdAt, monthStart),
        lt(message.createdAt, monthEnd),
        // Model replies only (as Home counts them): static out-of-hours,
        // handoff, order-status and quota notices are not AI answers.
        sql`jsonb_typeof(${message.metadata}->'creditMultiplier') = 'number'`,
      ),
    );
  return { used: row?.used ?? 0, isCounted: row?.isCounted ?? false };
}

/**
 * Whether the workspace may answer a turn now. Two limits apply: the plan's
 * monthly conversations (a conversation already answered this month may go
 * on; purchased credits lift this cap) and the credit-weighted monthly
 * message ceiling. After a trial ends the free limits apply and the merchant
 * notice says the trial ended.
 */
export async function checkWorkspaceChatQuota(
  workspaceId: string,
  overrideMonthlyLimit?: number,
  now: Date = new Date(),
  conversationId?: string,
) {
  const [{ plan, limits, trial }, usage, credits, conversations] =
    await Promise.all([
      resolveWorkspaceEntitlements(workspaceId, now),
      getWorkspaceQuotaUsage(workspaceId, now),
      countActiveCredits(workspaceId, now),
      countMonthlyConversations(workspaceId, now, conversationId),
    ]);
  const planLimit = overrideMonthlyLimit ?? limits.maxMonthlyMessages;
  // Purchased credits (#412) are spent only after the plan allowance: they
  // extend it while unexpired, so the turn is allowed below their sum.
  const limit = planLimit + credits;
  const conversationLimit = limits.maxMonthlyConversations;
  const isConversationAllowed =
    credits > 0 ||
    conversations.isCounted ||
    conversations.used < conversationLimit;
  const isWithinMessageLimit = usage.monthlyMessagesUsed < limit;
  const allowed = isWithinMessageLimit && isConversationAllowed;
  const hasTrialEnded =
    trial !== null && !trial.isActive && plan === BillingPlan.FREE;

  return {
    allowed,
    /** The credit ceiling alone: AI use that opens no conversation. */
    isWithinMessageLimit,
    plan,
    used: usage.monthlyMessagesUsed,
    limit,
    planLimit,
    credits,
    conversationsUsed: conversations.used,
    conversationLimit,
    trialEndsAt: trial?.endsAt.toISOString() ?? null,
    notice: hasTrialEnded
      ? TRIAL_ENDED_NOTICE
      : isConversationAllowed
        ? QUOTA_EXCEEDED_NOTICE
        : CONVERSATION_QUOTA_NOTICE,
  };
}

/**
 * Usage events of agent web lookups (issue #509) carry this `aiCostEvent`
 * model prefix: "web:search:<backend>" or "web:read:<backend>".
 */
export const WEB_LOOKUP_MODEL_PREFIX = "web:";

function utcMonthBounds(now: Date): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

/** Web searches and page reads the workspace made this UTC month. */
export async function countMonthlyWebLookups(
  workspaceId: string,
  now: Date = new Date(),
): Promise<number> {
  const { start, end } = utcMonthBounds(now);
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(aiCostEvent)
    .where(
      and(
        eq(aiCostEvent.workspaceId, workspaceId),
        like(aiCostEvent.model, `${WEB_LOOKUP_MODEL_PREFIX}%`),
        gte(aiCostEvent.createdAt, start),
        lt(aiCostEvent.createdAt, end),
      ),
    );
  return row?.count ?? 0;
}

/** The monthly web lookup quota: the plan's allowance and what is used. */
export async function getWebLookupQuota(
  workspaceId: string,
  plan?: string,
  now: Date = new Date(),
): Promise<{ used: number; limit: number; remaining: number }> {
  const [limits, used] = await Promise.all([
    plan === undefined
      ? resolveWorkspaceEntitlements(workspaceId).then((r) => r.limits)
      : getPlanEntitlements(plan),
    countMonthlyWebLookups(workspaceId, now),
  ]);
  const limit = limits.maxMonthlyWebLookups;
  return { used, limit, remaining: Math.max(0, limit - used) };
}

export async function assertWorkspaceAgentQuota(workspaceId: string) {
  const [{ plan, limits }, usage] = await Promise.all([
    resolveWorkspaceEntitlements(workspaceId),
    getWorkspaceQuotaUsage(workspaceId),
  ]);

  if (usage.agentsCount >= limits.maxAgents) {
    throw new HttpException(HttpStatusCode.PAYMENT_REQUIRED, {
      code: "billing.agent_quota_exceeded",
      message: `Your ${plan} plan allows at most ${limits.maxAgents} agents. Please upgrade to create more.`,
    });
  }
}

export async function assertWorkspaceStorageQuota(
  workspaceId: string,
  additionalBytes: number,
) {
  const [{ plan, limits }, usage] = await Promise.all([
    resolveWorkspaceEntitlements(workspaceId),
    getWorkspaceQuotaUsage(workspaceId),
  ]);

  if (
    usage.storageBytesUsed + Math.max(0, additionalBytes) >
    limits.maxStorageBytes
  ) {
    throw new HttpException(HttpStatusCode.PAYMENT_REQUIRED, {
      code: "billing.storage_quota_exceeded",
      message: `Storage quota exceeded for your ${plan} plan (${limits.maxStorageBytes} bytes). Please upgrade your plan.`,
    });
  }
}

/** An hourly, daily or weekly source re-sync needs Starter or higher. */
export async function assertWorkspaceCanScheduleResync(workspaceId: string) {
  const { plan, limits } = await resolveWorkspaceEntitlements(workspaceId);
  if (!limits.allowScheduledResync) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "billing.scheduled_resync_required",
      message: `Your ${plan} plan re-syncs sources manually only. Please upgrade to schedule re-syncs.`,
    });
  }
}

/** Hiding the widget's "Powered by" badge needs the Growth plan (#350). */
export async function assertWorkspaceCanHidePoweredBy(workspaceId: string) {
  const { plan, limits } = await resolveWorkspaceEntitlements(workspaceId);
  if (!limits.allowHidePoweredBy) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "billing.powered_by_required",
      message: `Your ${plan} plan must show the "Powered by" badge. Please upgrade to hide it.`,
    });
  }
}
