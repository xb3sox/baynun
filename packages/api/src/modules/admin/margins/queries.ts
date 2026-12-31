import { addInterval } from "@workspace/billing-web/moyasar";
import { inArray, sql } from "@workspace/db";
import { foundingSeat, order, organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { monthlyRevenue, paidSegments, pricedVariant } from "../funnel/mrr";
import {
  computeMarginReport,
  marginConfigFromEnv,
  marginPeriod,
  monthBounds,
} from "./calc";

import type {
  CashRevenue,
  MarginConfig,
  MarginReport,
  RateRevenue,
  SpreadRevenue,
  WhatsAppTemplateCount,
} from "./calc";
import type { SQL } from "@workspace/db";

/** The pool or a transaction. */
export type Executor =
  | typeof db
  | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Store whose payments are recorded as amounts (payment_attempt). */
const MOYASAR = "moyasar";

/**
 * The month's margin report (#588) from recorded data only, never a provider
 * API: AI cost from `ai_cost_event`; WhatsApp fees estimated from delivered
 * template messages; revenue from Moyasar payments (`payment_attempt`, net
 * of refunds, spread over the paid period) and, for Stripe, Lemon Squeezy
 * and Polar (no amounts stored), the configured price of each subscription
 * row and succeeded order.
 */
export async function getMarginReport(
  period: string,
  config: MarginConfig = marginConfigFromEnv(),
  {
    now = new Date(),
    executor = db,
  }: {
    /** Revenue is earned up to now in the current month (costs are to date). */
    now?: Date;
    /** A transaction to read in; defaults to the pool. */
    executor?: Executor;
  } = {},
): Promise<MarginReport> {
  const { start, end } = monthBounds(period);
  // Sequential: a transaction runs one statement at a time anyway.
  const aiCosts = await getAiCosts(executor, start, end);
  const whatsapp = await getWhatsAppTemplateCounts(executor, start, end);
  const spread = await getMoyasarPeriods(executor, start, end);
  const cash = await getMoyasarOneTime(executor, start, end);
  const rates = await getSubscriptionRates(executor, start, end);
  const orders = await getOrders(executor, start, end);

  const ids = [
    ...new Set(
      [...aiCosts, ...whatsapp, ...spread, ...cash, ...rates, ...orders].map(
        (row) => row.workspaceId,
      ),
    ),
  ];
  const workspaces =
    ids.length === 0
      ? []
      : await executor
          .select({ id: organization.id, name: organization.name })
          .from(organization)
          .where(inArray(organization.id, ids));

  return computeMarginReport({
    period,
    workspaces,
    aiCosts,
    whatsapp,
    spread,
    rates,
    cash: [...cash, ...orders],
    config,
    now,
  });
}

async function getAiCosts(executor: Executor, start: Date, end: Date) {
  const rows = await executor.execute<{
    workspaceId: string;
    costUsd: string;
  }>(sql`
    select workspace_id as "workspaceId",
      sum(estimated_cost_usd)::text as "costUsd"
    from ai_cost_event
    where created_at >= ${utc(start)} and created_at < ${utc(end)}
    group by workspace_id
  `);
  return rows.map((row) => ({
    workspaceId: row.workspaceId,
    costUsd: Number(row.costUsd),
  }));
}

/**
 * Delivered (charged) template sends on WhatsApp, by template category, with
 * those of deleted chats (`deleted_template_send`, #1101).
 */
function getWhatsAppTemplateCounts(
  executor: Executor,
  start: Date,
  end: Date,
): Promise<WhatsAppTemplateCount[]> {
  return countWhatsAppTemplates(executor, start, end, () => sql`true`);
}

/**
 * One workspace's charged template sends (the usage page, #413). Always
 * filtered: an empty id is refused, never read as "every workspace".
 */
export async function getWorkspaceWhatsAppTemplateCounts(
  executor: Executor,
  start: Date,
  end: Date,
  workspaceId: string,
): Promise<WhatsAppTemplateCount[]> {
  if (!workspaceId) throw new Error("workspaceId is required");
  return countWhatsAppTemplates(
    executor,
    start,
    end,
    (column) => sql`${column} = ${workspaceId}`,
  );
}

/**
 * Live and kept rows in one statement, so a delete in between is counted
 * once. The triggers of migration 0120 repeat what counts as charged and its
 * category: change both together. `start` and `end` are month bounds.
 */
async function countWhatsAppTemplates(
  executor: Executor,
  start: Date,
  end: Date,
  scope: (workspaceId: SQL) => SQL,
): Promise<WhatsAppTemplateCount[]> {
  const rows = await executor.execute<{
    workspaceId: string;
    category: string | null;
    count: string;
  }>(sql`
    select sent.workspace_id as "workspaceId", sent.category as "category",
      sum(sent.count)::text as "count"
    from (
      select c.workspace_id,
        coalesce(
          m.metadata -> 'whatsappTemplate' ->> 'category', t.category::text
        ) as category,
        1 as count
      from message m
      join conversation c on c.id = m.conversation_id
      left join whatsapp_template t
        on t.id = m.metadata -> 'whatsappTemplate' ->> 'templateId'
        and t.workspace_id = c.workspace_id
      where m.created_at >= ${utc(start)} and m.created_at < ${utc(end)}
        and c.channel = 'whatsapp'
        and m.metadata ? 'whatsappTemplate'
        and m.delivery_status in ('delivered', 'read')
        and ${scope(sql`c.workspace_id`)}
      union all
      select d.workspace_id, d.category, d.count
      from deleted_template_send d
      where d.period >= ${marginPeriod(start)}
        and d.period < ${marginPeriod(end)}
        and ${scope(sql`d.workspace_id`)}
    ) sent
    group by 1, 2
  `);
  return rows.map((row) => ({
    workspaceId: row.workspaceId,
    category: row.category,
    count: Number(row.count),
  }));
}

/** Paid Moyasar periods overlapping the month, net of refunds. */
async function getMoyasarPeriods(
  executor: Executor,
  start: Date,
  end: Date,
): Promise<SpreadRevenue[]> {
  const rows = await executor.execute<{
    workspaceId: string;
    net: number;
    currency: string;
    interval: string;
    startsAt: Date | string;
  }>(sql`
    select pa.reference_id as "workspaceId",
      (pa.amount - pa.refunded_amount) as "net",
      pa.currency as "currency",
      pa.interval as "interval",
      s.period_starts_at as "startsAt"
    from payment_attempt pa
    join subscription s on s.id = pa.subscription_id
    where pa.provider = ${MOYASAR}
      and pa.status in ('paid', 'partially_refunded')
      and pa.interval is not null
      and s.period_starts_at < ${utc(end)}
      and s.period_starts_at >= ${utc(start)} - interval '1 year 1 day'
  `);
  return rows.flatMap((row) => {
    const startsAt = fromUtc(row.startsAt);
    const endsAt = periodEnd(startsAt, row.interval);
    if (!endsAt || row.net <= 0) return [];
    return [
      {
        workspaceId: row.workspaceId,
        amountMinor: row.net,
        currency: row.currency,
        startsAt,
        endsAt,
      },
    ];
  });
}

/** One-time Moyasar payments (one-time plans, top-ups) paid in the month. */
async function getMoyasarOneTime(
  executor: Executor,
  start: Date,
  end: Date,
): Promise<CashRevenue[]> {
  const rows = await executor.execute<{
    workspaceId: string;
    net: number;
    currency: string;
  }>(sql`
    select reference_id as "workspaceId",
      (amount - refunded_amount) as "net",
      currency as "currency"
    from payment_attempt
    where provider = ${MOYASAR}
      and status in ('paid', 'partially_refunded')
      and interval is null
      and paid_at >= ${utc(start)} and paid_at < ${utc(end)}
  `);
  return rows.map((row) => ({
    workspaceId: row.workspaceId,
    amountMinor: row.net,
    currency: row.currency,
  }));
}

/**
 * Other stores' subscriptions that were paid for during the month: active
 * from creation (or the trial's end) to the end of the current period.
 * Only `active` and `canceled` (paid to its end) count: a `past_due`,
 * `unpaid` or `paused` row's period is not known to be paid, so it is left
 * out (understating revenue alerts early rather than late). A period ended by
 * a refund (#980) earns nothing; the periods before it still count.
 */
async function getSubscriptionRates(
  executor: Executor,
  start: Date,
  end: Date,
): Promise<RateRevenue[]> {
  const rows = await executor.execute<{
    workspaceId: string;
    variantId: string;
    activeFrom: Date | string;
    activeTo: Date | string;
    createdAt: Date | string;
    periodEndsAt: Date | string;
    store: string;
    isRefundedFounding: boolean;
  }>(sql`
    select cu.reference_id as "workspaceId",
      s.variant_id as "variantId",
      s.created_at as "createdAt",
      s.period_ends_at as "periodEndsAt",
      s.store,
      r.founding as "isRefundedFounding",
      greatest(s.created_at, coalesce(s.trial_ends_at, s.created_at)) as "activeFrom",
      paid.until as "activeTo"
    from subscription s
    join customer cu on cu.id = s.customer_id
    cross join lateral (
      select count(*) > 0 as "refunded",
        coalesce(bool_or(pa.founding), false) as "founding"
      from payment_attempt pa
      where pa.subscription_id = s.id and pa.status = 'refunded'
    ) r
    cross join lateral (
      select case when r.refunded then s.period_starts_at
        else s.period_ends_at end as "until"
    ) paid
    where s.store <> ${MOYASAR}
      and (r.refunded or s.status in ('active', 'canceled'))
      and paid.until > greatest(s.created_at, coalesce(s.trial_ends_at, s.created_at))
      and greatest(s.created_at, coalesce(s.trial_ends_at, s.created_at)) < ${utc(end)}
      and paid.until > ${utc(start)}
  `);
  // At most 50 rows. These stores pay the founding price (#1081).
  const seats = new Map(
    (await executor.select().from(foundingSeat)).map((seat) => [
      seat.workspaceId,
      seat,
    ]),
  );
  return rows.flatMap((row) =>
    paidSegments(
      row.variantId,
      {
        seat: seats.get(row.workspaceId) ?? null,
        createdAt: fromUtc(row.createdAt),
        periodEndsAt: fromUtc(row.periodEndsAt),
        store: row.store,
        isRefundedFounding: row.isRefundedFounding,
      },
      { from: fromUtc(row.activeFrom), to: fromUtc(row.activeTo) },
    ).flatMap(({ priced, from, to }) => {
      const monthlyMinor = monthlyRevenue(priced);
      if (!priced || monthlyMinor <= 0) return [];
      return [
        {
          workspaceId: row.workspaceId,
          monthlyMinor,
          currency: priced.currency,
          activeFrom: from,
          activeTo: to,
        },
      ];
    }),
  );
}

/** Other stores' succeeded one-time orders in the month, at config price. */
async function getOrders(
  executor: Executor,
  start: Date,
  end: Date,
): Promise<CashRevenue[]> {
  const rows = await executor.execute<{
    workspaceId: string;
    variantId: string;
  }>(sql`
    select cu.reference_id as "workspaceId", o.variant_id as "variantId"
    from ${order} o
    join customer cu on cu.id = o.customer_id
    where o.store <> ${MOYASAR}
      and o.status = 'succeeded'
      and o.created_at >= ${utc(start)} and o.created_at < ${utc(end)}
  `);
  return rows.flatMap((row) => {
    const priced = pricedVariant(row.variantId);
    if (!priced || priced.cost <= 0) return [];
    return [
      {
        workspaceId: row.workspaceId,
        amountMinor: priced.cost,
        currency: priced.currency,
      },
    ];
  });
}

/** The end of a paid Moyasar period (the grant's calendar rule). */
function periodEnd(from: Date, interval: string): Date | null {
  try {
    return addInterval(from, interval);
  } catch {
    return null;
  }
}

/** A UTC instant for the `timestamp` (no zone, UTC) columns. */
export const utc = (at: Date) =>
  sql`(${at.toISOString()}::timestamptz at time zone 'UTC')`;

/** A raw `timestamp` value (UTC, no zone; a string from raw SQL) as a Date. */
export function fromUtc(value: Date | string): Date {
  if (value instanceof Date) return value;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
}
