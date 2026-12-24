import { getActivePlan, getPlanEntitlements } from "@workspace/billing";
import { sql } from "@workspace/db";
import { conversation, message, order } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { humanTookPartSql } from "../../analysis/signals";
import { replyCredits } from "../../billing/entitlements";
import { DEMO_WORKSPACE_ID } from "../../demo/config";
import { marginPeriod } from "../margins/calc";
import { fromUtc, utc } from "../margins/queries";
import {
  HEALTH_LEVEL_BELOW,
  HEALTH_LEVELS,
  HEALTH_THRESHOLDS,
  HEALTH_WEIGHTS,
  scoreHealth,
  sortByRisk,
} from "./calc";

import type { Executor } from "../margins/queries";
import type { HealthLevel, HealthMetrics, HealthRow } from "./calc";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Our own failure to create the Moyasar invoice (`checkout.ts`), not the payer's. */
const INVOICE_CREATE_FAILED = "invoice_create_failed";

export interface HealthReport {
  generatedAt: Date;
  /** Workspaces scored, before the level filter and the limit. */
  total: number;
  /** Workspaces per level, before the level filter and the limit. */
  levels: Record<HealthLevel, number>;
  weights: typeof HEALTH_WEIGHTS;
  thresholds: typeof HEALTH_THRESHOLDS;
  levelBelow: typeof HEALTH_LEVEL_BELOW;
  /** Riskiest first. */
  rows: HealthRow[];
}

export interface HealthReportOptions {
  now?: Date;
  /** A transaction to read in; defaults to the pool. */
  executor?: Executor;
  /** Only this level's workspaces. */
  level?: HealthLevel;
  /** At most this many rows (riskiest first); all when unset. */
  limit?: number;
}

/**
 * Every workspace's health score at `now` (#586), from recorded data only:
 * conversations and their messages, the monthly AI quota, owner sessions
 * and payments. Each signal is one platform-wide query, read through the
 * per-workspace indexes; nothing is stored.
 */
export async function getHealthReport({
  now = new Date(),
  executor = db,
  level,
  limit,
}: HealthReportOptions = {}): Promise<HealthReport> {
  // Sequential: a transaction runs one statement at a time anyway.
  const workspaces = await getWorkspaces(executor, now);
  const activity = await getActivity(executor, now);
  const used = await getQuotaUsed(executor, now);
  const limits = await getQuotaLimits(executor, now);
  const owners = await getOwnerLastSeen(executor, now);
  const failed = await getFailedPayments(executor, now);

  const scored = workspaces.map((workspace) => {
    const facts = activity.get(workspace.id);
    const metrics: HealthMetrics = {
      activated: facts?.activated ?? false,
      conversations7d: facts?.current ?? 0,
      conversationsPrev7d: facts?.previous ?? 0,
      handedOver7d: facts?.handed ?? 0,
      quotaUsed: used.get(workspace.id) ?? 0,
      quotaLimit:
        limits.get(workspace.id) ??
        getPlanEntitlements(null).maxMonthlyMessages,
      ownerLastSeenAt: owners.get(workspace.id) ?? null,
      failedPayments: failed.get(workspace.id) ?? 0,
    };
    return {
      workspaceId: workspace.id,
      name: workspace.name,
      createdAt: workspace.createdAt,
      metrics,
      ...scoreHealth(metrics, now),
    };
  });

  const levels = Object.fromEntries(
    HEALTH_LEVELS.map((key) => [
      key,
      scored.filter((row) => row.level === key).length,
    ]),
  ) as Record<HealthLevel, number>;
  const rows = sortByRisk(
    level ? scored.filter((row) => row.level === level) : scored,
  );

  return {
    generatedAt: now,
    total: scored.length,
    levels,
    weights: HEALTH_WEIGHTS,
    thresholds: HEALTH_THRESHOLDS,
    levelBelow: HEALTH_LEVEL_BELOW,
    rows: limit === undefined ? rows : rows.slice(0, limit),
  };
}

async function getWorkspaces(executor: Executor, now: Date) {
  const rows = await executor.execute<{
    id: string;
    name: string;
    createdAt: Date | string;
  }>(sql`
    select id, name, created_at as "createdAt"
    from organization
    -- The shared demo workspace (#580) is no customer.
    where created_at < ${utc(now)} and id <> ${DEMO_WORKSPACE_ID}
  `);
  return rows.map((row) => ({ ...row, createdAt: fromUtc(row.createdAt) }));
}

/**
 * Per workspace: whether it ever gave a cited answer (the funnel's
 * activation, #352), and its customer conversations (not the playground)
 * started in the last 7 days, the 7 before, and the last 7 days' a person
 * took part in (#607's handoff check). Both laterals read the
 * `conversation_workspace_*` indexes per workspace, then messages by
 * conversation; activation stops at the first cited answer.
 */
async function getActivity(executor: Executor, now: Date) {
  const weekStart = new Date(now.getTime() - 7 * DAY_MS);
  const previousStart = new Date(now.getTime() - 14 * DAY_MS);
  const rows = await executor.execute<{
    workspaceId: string;
    activated: boolean;
    current: number;
    previous: number;
    handed: number;
  }>(sql`
    select o.id as "workspaceId",
      (a.hit is not null) as "activated",
      w.current as "current",
      w.previous as "previous",
      w.handed as "handed"
    from organization o
    -- A lateral with limit 1, not exists: the planner would hash every
    -- message ever sent; this stops at each workspace's first hit.
    left join lateral (
      select true as hit
      from conversation c
      join message m on m.conversation_id = c.id
      where c.workspace_id = o.id
        and m.sender_type = 'agent'
        and m.is_refusal = false
        and m.created_at < ${utc(now)}
        and exists (select 1 from message_source s where s.message_id = m.id)
      limit 1
    ) a on true
    cross join lateral (
      select
        (count(*) filter (
          where ${conversation.createdAt} >= ${utc(weekStart)}))::int as current,
        (count(*) filter (
          where ${conversation.createdAt} < ${utc(weekStart)}))::int as previous,
        (count(*) filter (
          where ${conversation.createdAt} >= ${utc(weekStart)}
            and ${humanTookPartSql(conversation.id)}))::int as handed
      from ${conversation}
      where ${conversation.workspaceId} = o.id
        and ${conversation.channel} <> 'playground'
        and ${conversation.createdAt} >= ${utc(previousStart)}
        and ${conversation.createdAt} < ${utc(now)}
    ) w
    where o.created_at < ${utc(now)}
  `);
  return new Map(rows.map((row) => [row.workspaceId, row]));
}

/**
 * AI credits used this UTC month up to now, per workspace: the enforced
 * count (`countMonthlyUsage`, usage of deleted content included),
 * platform-wide through `message_created_at_idx`. `IS DISTINCT FROM` is
 * upper case: the worker bundle's dependency check reads a lower-case
 * from-and-quote as an import.
 */
async function getQuotaUsed(executor: Executor, now: Date) {
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const rows = await executor.execute<{ workspaceId: string; used: number }>(
    sql`
      select u.workspace_id as "workspaceId", ceil(sum(u.credits))::int as "used"
      from (
        select c.workspace_id, ${replyCredits} as credits
        from ${message}
        join conversation c on c.id = ${message.conversationId}
        where ${message.senderType} = 'agent'
          and ${message.createdAt} >= ${utc(monthStart)}
          and ${message.createdAt} < ${utc(now)}
          and (${message.metadata} ->> 'quotaExceeded') IS DISTINCT FROM 'true'
        union all
        select workspace_id, credits
        from deleted_usage
        where period = ${marginPeriod(now)}
      ) u
      group by u.workspace_id
    `,
  );
  return new Map(rows.map((row) => [row.workspaceId, row.used]));
}

/**
 * The enforced monthly limit per billed workspace: its plan's allowance
 * (as `checkWorkspaceChatQuota` resolves it) plus unexpired credits.
 * Workspaces with neither keep the Free allowance (the caller's default).
 */
async function getQuotaLimits(executor: Executor, now: Date) {
  const customers = await executor.query.customer.findMany({
    with: { subscriptions: true, orders: true },
  });
  const byWorkspace = new Map<string, typeof customers>();
  for (const row of customers) {
    byWorkspace.set(row.referenceId, [
      ...(byWorkspace.get(row.referenceId) ?? []),
      row,
    ]);
  }
  const credits = await executor.execute<{
    workspaceId: string;
    credits: number;
  }>(sql`
    select workspace_id as "workspaceId", sum(credits)::int as "credits"
    from message_credit
    where granted_at <= ${utc(now)}
      and expires_at > ${utc(now)}
      and revoked_at is null
    group by workspace_id
  `);
  const creditsBy = new Map(
    credits.map((row) => [row.workspaceId, row.credits]),
  );

  const limits = new Map<string, number>();
  for (const id of new Set([...byWorkspace.keys(), ...creditsBy.keys()])) {
    const plan = getActivePlan(byWorkspace.get(id) ?? []);
    limits.set(
      id,
      getPlanEntitlements(plan).maxMonthlyMessages + (creditsBy.get(id) ?? 0),
    );
  }
  return limits;
}

/**
 * The last time any owner of the workspace was signed in: the newest of
 * their sessions' sign-in or refresh. Sessions an admin opened while
 * impersonating do not count. A signed-out session is deleted, so an owner
 * who signed out everywhere has no session on record: that is unknown, not
 * idle (no durable last sign-in is stored; `account.updated_at` moves on
 * OAuth token refresh and password change, not on sign-in).
 */
async function getOwnerLastSeen(executor: Executor, now: Date) {
  const rows = await executor.execute<{
    workspaceId: string;
    lastSeenAt: Date | string;
  }>(sql`
    select m.organization_id as "workspaceId",
      least(max(greatest(s.created_at, s.updated_at)), ${utc(now)}) as "lastSeenAt"
    from member m
    join session s on s.user_id = m.user_id
    where 'owner' = any(string_to_array(m.role, ','))
      and s.impersonated_by is null
      and s.created_at < ${utc(now)}
    group by m.organization_id
  `);
  return new Map(rows.map((row) => [row.workspaceId, fromUtc(row.lastSeenAt)]));
}

/**
 * Failed payments per workspace in the last `failedPaymentDays`:
 *
 * - Moyasar attempts that failed or were rejected at the gateway (an
 *   invoice exists; our own `invoice_create_failed` is not the customer's),
 *   and renewal invoices that expired unpaid, dated by when they failed
 *   (`created_at`) or expired (`expired_at`), unless the workspace paid
 *   after them;
 * - other stores' failed orders, unless the customer bought since;
 * - subscriptions now past due or unpaid, unless a later period of the same
 *   customer superseded them (Moyasar leaves a lapsed period `past_due`
 *   after the next one is paid: the renewal sweep's `superseded()` rule), and
 *   unless a refund ended them (Stripe, #980: `unpaid` until cancelled).
 */
async function getFailedPayments(executor: Executor, now: Date) {
  const since = new Date(
    now.getTime() - HEALTH_THRESHOLDS.failedPaymentDays * DAY_MS,
  );
  const rows = await executor.execute<{
    workspaceId: string;
    failed: number;
  }>(sql`
    select failures.workspace_id as "workspaceId", count(*)::int as "failed"
    from (
      select pa.reference_id as workspace_id
      from payment_attempt pa
      where ((pa.status in ('failed', 'rejected')
            and pa.provider_invoice_id is not null
            and pa.failure_reason is distinct from ${INVOICE_CREATE_FAILED})
          or (pa.status = 'expired' and pa.renews_subscription_id is not null))
        and coalesce(pa.expired_at, pa.created_at) >= ${utc(since)}
        and coalesce(pa.expired_at, pa.created_at) < ${utc(now)}
        and not exists (
          select 1 from payment_attempt paid
          where paid.reference_id = pa.reference_id
            and paid.status in ('paid', 'partially_refunded')
            and paid.paid_at > pa.created_at
            and paid.paid_at < ${utc(now)}
        )
      union all
      select cu.reference_id
      from ${order} o
      join customer cu on cu.id = o.customer_id
      where o.status = 'failed'
        and o.updated_at >= ${utc(since)}
        and o.updated_at < ${utc(now)}
        and not exists (
          select 1 from ${order} bought
          where bought.customer_id = o.customer_id
            and bought.status = 'succeeded'
            and bought.created_at > o.created_at
            and bought.created_at < ${utc(now)}
        )
      union all
      select cu.reference_id
      from subscription s
      join customer cu on cu.id = s.customer_id
      where s.status in ('past_due', 'unpaid')
        and s.created_at < ${utc(now)}
        and not exists (
          select 1 from subscription later
          where later.customer_id = s.customer_id
            and later.status in ('active', 'trialing', 'past_due')
            and later.period_ends_at > s.period_ends_at
            and later.created_at < ${utc(now)}
        )
        and not exists (
          select 1 from payment_attempt refund
          where refund.subscription_id = s.id
            and refund.provider = 'stripe'
            and refund.status = 'refunded'
        )
    ) failures
    group by failures.workspace_id
  `);
  return new Map(rows.map((row) => [row.workspaceId, row.failed]));
}
