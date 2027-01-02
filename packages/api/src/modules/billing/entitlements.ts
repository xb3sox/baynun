import {
  BillingPlan,
  findTopUpPackById,
  getActivePlan,
  getPlanEntitlements,
  isSubscriptionActive,
  PLAN_ENTITLEMENTS,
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
  deletedUsage,
  message,
  paymentAttempt,
  subscription,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { marginPeriod } from "../admin/margins/calc";
import { DEMO_WORKSPACE_ENTITLEMENTS, isDemoWorkspace } from "../demo/config";
import { countActiveCredits, creditPeriodEnd } from "./credits";
import { workspaceStorageBytes } from "./storage-usage";

import type { PlanEntitlements } from "@workspace/billing";

export const QUOTA_EXCEEDED_NOTICE =
  "Monthly message limit reached for your current plan. Please upgrade your workspace plan to continue.";

export const CONVERSATION_QUOTA_NOTICE =
  "Monthly conversation limit reached for your current plan. Please upgrade your workspace plan to continue.";

export const TRIAL_ENDED_NOTICE =
  "Your 14-day trial has ended and the Free plan limit is reached. Please upgrade your workspace plan to continue.";

export interface WorkspaceQuotaUsage {
  agentsCount: number;
  /** AI credits used this UTC month (see `countMonthlyUsage`). */
  monthlyMessagesUsed: number;
  /** Conversations the AI answered this UTC month. */
  monthlyConversationsUsed: number;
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

export interface MonthlyUsage {
  /**
   * AI credits: every agent message (all channels, playground included),
   * weighted by its credit multiplier, except stored quota-exceeded notices,
   * which are not AI replies.
   */
  credits: number;
  /**
   * Conversations the AI answered. Model replies only (as Home counts them):
   * static out-of-hours, handoff, order-status and quota notices do not count.
   */
  conversations: number;
  /** Whether the `conversationId` asked about is one of `conversations`. */
  isCounted: boolean;
}

/**
 * What the workspace used in the UTC calendar month of `now`: the one count
 * behind the quota, the billing page and the quota emails. Usage of deleted
 * content is included (`deleted_usage`, issue #1026), read in the same
 * statement so that a concurrent delete is neither missed nor counted twice.
 */
export async function countMonthlyUsage(
  workspaceId: string,
  now: Date = new Date(),
  conversationId?: string,
): Promise<MonthlyUsage> {
  const { start, end } = utcMonthBounds(now);
  const isModelReply = sql`jsonb_typeof(${message.metadata}->'creditMultiplier') = 'number'`;
  const deleted = (
    column: typeof deletedUsage.credits | typeof deletedUsage.conversations,
  ) =>
    sql`(SELECT COALESCE(SUM(${column}), 0) FROM ${deletedUsage} WHERE ${and(
      eq(deletedUsage.workspaceId, workspaceId),
      eq(deletedUsage.period, marginPeriod(now)),
    )})`;
  const [row] = await db
    .select({
      credits: sql<number>`CEIL(COALESCE(SUM(${replyCredits}) FILTER (
        WHERE (${message.metadata}->>'quotaExceeded') IS DISTINCT FROM 'true'
      ), 0) + ${deleted(deletedUsage.credits)})::int`,
      conversations: sql<number>`(COUNT(DISTINCT ${message.conversationId}) FILTER (
        WHERE ${isModelReply}
      ) + ${deleted(deletedUsage.conversations)})::int`,
      isCounted: conversationId
        ? sql<boolean>`COALESCE(BOOL_OR(${message.conversationId} = ${conversationId} AND ${isModelReply}), false)`
        : sql<boolean>`false`,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(message.senderType, "agent"),
        gte(message.createdAt, start),
        lt(message.createdAt, end),
      ),
    );
  return row ?? { credits: 0, conversations: 0, isCounted: false };
}

/** The credits of `countMonthlyUsage`. */
export async function countMonthlyAgentCredits(
  workspaceId: string,
  now: Date = new Date(),
): Promise<number> {
  return (await countMonthlyUsage(workspaceId, now)).credits;
}

/**
 * The monthly AI quota as enforced: credits used this month and the limit
 * (plan allowance + unexpired purchased credits), and which automatic replies
 * a limit has paused until `resetsAt` (#1129). Reads `checkWorkspaceChatQuota`
 * so the shown and enforced quota cannot drift.
 */
export async function getMonthlyMessageQuota(
  workspaceId: string,
  now: Date = new Date(),
) {
  const { used, limit, planLimit, credits, allowed, isWithinMessageLimit } =
    await checkWorkspaceChatQuota(workspaceId, undefined, now);
  // Used-up credits stop every reply; the conversation limit only new ones.
  const paused: "all" | "new" | null = !isWithinMessageLimit
    ? "all"
    : allowed
      ? null
      : "new";
  return {
    used,
    limit,
    planLimit,
    credits,
    paused,
    resetsAt: creditPeriodEnd(now),
  };
}

export async function getWorkspaceQuotaUsage(
  workspaceId: string,
  now: Date = new Date(),
): Promise<WorkspaceQuotaUsage> {
  const [[agentAgg], monthly, storageBytesUsed] = await Promise.all([
    db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(agent)
      .where(eq(agent.workspaceId, workspaceId)),
    countMonthlyUsage(workspaceId, now),
    workspaceStorageBytes(workspaceId),
  ]);

  return {
    agentsCount: agentAgg?.count ?? 0,
    monthlyMessagesUsed: monthly.credits,
    monthlyConversationsUsed: monthly.conversations,
    storageBytesUsed,
  };
}

/**
 * The monthly conversation limit as enforced, or null when there is none:
 * purchased credits (#412) lift it while they are active.
 */
export const enforcedConversationLimit = (
  limits: Pick<PlanEntitlements, "maxMonthlyConversations">,
  activeCredits: number,
): number | null => (activeCredits > 0 ? null : limits.maxMonthlyConversations);

/** Whether a plan we sell raises both monthly limits above `limits`. */
const hasHigherPlan = (limits: PlanEntitlements) =>
  Object.values(PLAN_ENTITLEMENTS).some(
    (plan) =>
      plan.maxMonthlyConversations > limits.maxMonthlyConversations &&
      plan.maxMonthlyMessages > limits.maxMonthlyMessages,
  );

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
  const [{ plan, limits, trial }, usage, credits] = await Promise.all([
    resolveWorkspaceEntitlements(workspaceId, now),
    countMonthlyUsage(workspaceId, now, conversationId),
    countActiveCredits(workspaceId, now),
  ]);
  const planLimit = overrideMonthlyLimit ?? limits.maxMonthlyMessages;
  // Purchased credits (#412) are spent only after the plan allowance: they
  // extend it while unexpired, so the turn is allowed below their sum.
  const limit = planLimit + credits;
  const conversationLimit = enforcedConversationLimit(limits, credits);
  const isConversationAllowed =
    conversationLimit === null ||
    usage.isCounted ||
    usage.conversations < conversationLimit;
  const isWithinMessageLimit = usage.credits < limit;
  const allowed = isWithinMessageLimit && isConversationAllowed;
  const hasTrialEnded =
    trial !== null && !trial.isActive && plan === BillingPlan.FREE;

  return {
    allowed,
    /** The credit ceiling alone: AI use that opens no conversation. */
    isWithinMessageLimit,
    plan,
    used: usage.credits,
    limit,
    planLimit,
    credits,
    conversationsUsed: usage.conversations,
    /** Null while purchased credits lift the conversation limit. */
    conversationLimit,
    hasHigherPlan: hasHigherPlan(limits),
    /** When it was checked: the usage is of this moment's UTC month. */
    checkedAt: now,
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
