import { and, eq, gt, inArray, sql } from "@workspace/db";
import { customer, foundingSeat, subscription } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { DEMO_WORKSPACE_ID } from "../../demo/config";
import { countDemoFunnel } from "../../demo/service";
import { countCancellations } from "../cancellations/queries";
import { marginConfigFromEnv } from "../margins/calc";
import { monthlyRevenueSar, paidVariant } from "./mrr";

import type { GetFunnelInput } from "../../../schema";

// Channels a real customer reaches; playground traffic is the owner testing.
const LIVE_CHANNELS = sql`('widget', 'hosted', 'whatsapp', 'telegram', 'messenger', 'instagram', 'api', 'email')`;

interface FunnelCounts {
  workspaces: number;
  withAgent: number;
  withReadySource: number;
  firstCitedAnswer: number;
  activatedWithin24h: number;
  live: number;
}

/**
 * Launch funnel for workspaces created in the cohort window, derived from
 * existing tables: no tracking events, no personal data (#352).
 */
export const getFunnel = async ({ days }: GetFunnelInput) => {
  const [row] = await db.execute<Record<keyof FunnelCounts, string>>(sql`
    with cohort as (
      select o.id, o.created_at
      from organization o
      where o.created_at >= now() - make_interval(days => ${days})
        and o.id <> ${DEMO_WORKSPACE_ID}
    ),
    first_cited as (
      select c.workspace_id, min(m.created_at) as at
      from conversation c
      join message m on m.conversation_id = c.id
      where m.sender_type = 'agent'
        and m.is_refusal = false
        and exists (select 1 from message_source s where s.message_id = m.id)
        and c.workspace_id in (select id from cohort)
      group by c.workspace_id
    )
    select
      count(*) as "workspaces",
      count(*) filter (where exists (
        select 1 from agent a where a.workspace_id = k.id
      )) as "withAgent",
      count(*) filter (where exists (
        select 1 from data_source d
        where d.workspace_id = k.id and d.status = 'ready'
      )) as "withReadySource",
      count(f.at) as "firstCitedAnswer",
      count(*) filter (
        where f.at <= k.created_at + interval '24 hours'
      ) as "activatedWithin24h",
      count(*) filter (where exists (
        select 1 from conversation c
        where c.workspace_id = k.id and c.channel in ${LIVE_CHANNELS}
      )) as "live"
    from cohort k
    left join first_cited f on f.workspace_id = k.id
  `);

  const counts: FunnelCounts = {
    workspaces: Number(row?.workspaces ?? 0),
    withAgent: Number(row?.withAgent ?? 0),
    withReadySource: Number(row?.withReadySource ?? 0),
    firstCitedAnswer: Number(row?.firstCitedAnswer ?? 0),
    activatedWithin24h: Number(row?.activatedWithin24h ?? 0),
    live: Number(row?.live ?? 0),
  };

  const [bySource, byUtmSource, byPartner, demos, cancellations] =
    await Promise.all([
      getSplit(days, "heardFrom"),
      getSplit(days, "utmSource"),
      getSplit(days, "partnerCode"),
      countDemoFunnel(new Date(Date.now() - days * 24 * 60 * 60 * 1000)),
      countCancellations(days),
    ]);

  return {
    days,
    ...counts,
    // Demo bots from a store URL (#580): created, chatted with, claimed.
    demoCreated: demos.created,
    demoChatted: demos.chatted,
    demoClaimed: demos.claimed,
    ...(await getRevenue()),
    split: { bySource, byUtmSource, byPartner },
    // Cancel flow answers in the same window, by reason (#585).
    cancellations,
  };
};

// Signup source columns the funnel splits by (issue #564).
const SPLIT_COLUMNS = {
  heardFrom: "heard_from",
  utmSource: "utm_source",
  partnerCode: "partner_code",
} as const;

interface SplitRow {
  key: string | null;
  workspaces: number;
  live: number;
  activatedWithin24h: number;
  paying: number;
}

/**
 * The cohort's stores connected (live with customers), activation (first
 * cited answer within 24h) and paying stores, per signup source value. A null
 * key is workspaces without one.
 */
const getSplit = async (
  days: number,
  dimension: keyof typeof SPLIT_COLUMNS,
): Promise<SplitRow[]> => {
  const column = sql.identifier(SPLIT_COLUMNS[dimension]);
  const rows = await db.execute<Record<keyof SplitRow, string | null>>(sql`
    with cohort as (
      select o.id, o.created_at, a.${column} as key
      from organization o
      left join signup_attribution a on a.organization_id = o.id
      where o.created_at >= now() - make_interval(days => ${days})
        and o.id <> ${DEMO_WORKSPACE_ID}
    ),
    first_cited as (
      select c.workspace_id, min(m.created_at) as at
      from conversation c
      join message m on m.conversation_id = c.id
      where m.sender_type = 'agent'
        and m.is_refusal = false
        and exists (select 1 from message_source s where s.message_id = m.id)
        and c.workspace_id in (select id from cohort)
      group by c.workspace_id
    )
    select
      k.key as "key",
      count(*) as "workspaces",
      count(*) filter (where exists (
        select 1 from conversation c
        where c.workspace_id = k.id and c.channel in ${LIVE_CHANNELS}
      )) as "live",
      count(*) filter (
        where f.at <= k.created_at + interval '24 hours'
      ) as "activatedWithin24h",
      count(*) filter (where exists (
        select 1 from subscription s
        join customer cu on cu.id = s.customer_id
        where cu.reference_id = k.id
          and s.status = 'active'
          and s.period_ends_at > now()
      )) as "paying"
    from cohort k
    left join first_cited f on f.workspace_id = k.id
    group by k.key
    order by count(*) desc, k.key nulls last
  `);

  return rows.map((row) => ({
    key: row.key,
    workspaces: Number(row.workspaces ?? 0),
    live: Number(row.live ?? 0),
    activatedWithin24h: Number(row.activatedWithin24h ?? 0),
    paying: Number(row.paying ?? 0),
  }));
};

/** Paying workspaces and MRR (SAR halalas) across all workspaces, not the cohort. */
export const getRevenue = async ({
  workspaceIds,
}: { workspaceIds?: string[] } = {}) => {
  const paid = await db
    .selectDistinctOn([customer.referenceId], {
      referenceId: customer.referenceId,
      variantId: subscription.variantId,
      createdAt: subscription.createdAt,
      periodEndsAt: subscription.periodEndsAt,
      store: subscription.store,
      seat: foundingSeat,
    })
    .from(subscription)
    .innerJoin(customer, eq(customer.id, subscription.customerId))
    .leftJoin(foundingSeat, eq(foundingSeat.workspaceId, customer.referenceId))
    .where(
      and(
        eq(subscription.status, "active"),
        gt(subscription.periodEndsAt, sql`now()`),
        workspaceIds ? inArray(customer.referenceId, workspaceIds) : undefined,
      ),
    );

  // USD plans (#902) count at the margin report's SAR rate.
  const { sarPerUsd } = marginConfigFromEnv();
  const now = new Date();
  return {
    payingWorkspaces: paid.length,
    mrr: paid.reduce(
      (sum, row) =>
        sum +
        monthlyRevenueSar(paidVariant(row.variantId, row, now), sarPerUsd),
      0,
    ),
  };
};
