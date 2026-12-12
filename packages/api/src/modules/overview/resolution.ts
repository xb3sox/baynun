/**
 * Conversation outcomes and the strict AI resolution rate (issue #607), for
 * the conversations that started in an Analytics period (whole UTC days, as
 * the rest of the overview), optionally one agent's and one channel's.
 *
 * A conversation counts as resolved by the AI only when all of these hold:
 *
 * - the analysis outcome is `resolved` (not a lead, a booking, a handoff,
 *   unresolved or still going on);
 * - no person took part: no handoff and no staff reply, even one after the
 *   analysis ran;
 * - the customer was not unhappy: the analysed sentiment is not negative,
 *   the conversation was not rated thumbs down and no reply in it was;
 * - the customer did not come back with the same issue: no later
 *   conversation of the same contact (else the same visitor) within
 *   `CAME_BACK_DAYS` of this one's last message has the same analysed topic
 *   or intent.
 *
 * That last check is only complete once the window is over, so a finished
 * conversation quiet for less than `CAME_BACK_DAYS` is `pending`: counted
 * neither as resolved nor against the rate. The rate is AI resolutions over
 * the settled finished conversations (every outcome but `ongoing`).
 * Playground conversations never count; every query is scoped by the
 * workspace id from the route.
 */
import { and, eq, gte, isNotNull, lt, ne, sql } from "@workspace/db";
import {
  CONVERSATION_OUTCOMES,
  conversation,
  conversationAnalysis,
  conversationChannelEnum,
  messageFeedback,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { humanTookPartSql } from "../analysis/signals";
import { listWorkspaceAgents, periodWindow } from "./service";

import type { OverviewPeriod } from "./service";
import type { SQL } from "@workspace/db";
import type { ConversationOutcome } from "@workspace/db/schema";

/** A later conversation on the same issue this soon means it came back. */
export const CAME_BACK_DAYS = 7;

/** The channels the report can be filtered by (never the playground). */
export const RESOLUTION_CHANNELS = conversationChannelEnum.enumValues.filter(
  (channel) => channel !== "playground",
);

export type ResolutionChannel = (typeof RESOLUTION_CHANNELS)[number];

type Channel = (typeof conversationChannelEnum.enumValues)[number];

interface Counts {
  analyzed: number;
  finished: number;
  /** Finished, but still in the return window. */
  pending: number;
  aiResolved: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A later conversation of the same customer about the same issue. */
function cameBackSql() {
  return sql`exists (
    select 1 from ${conversation} as later
    join ${conversationAnalysis} as later_analysis
      on later_analysis.conversation_id = later.id
      and later_analysis.workspace_id = later.workspace_id
    where later.workspace_id = ${conversation.workspaceId}
      and later.id <> ${conversation.id}
      and later.channel <> 'playground'
      and later.created_at > ${conversation.createdAt}
      and later.created_at <= ${conversation.lastMessageAt} + make_interval(days => ${CAME_BACK_DAYS})
      and (later.contact_id = ${conversation.contactId}
        or (${conversation.contactId} is null
          and later.visitor_id = ${conversation.visitorId}))
      and ((coalesce(${conversationAnalysis.topic}, '') <> ''
          and later_analysis.topic = ${conversationAnalysis.topic})
        or (coalesce(${conversationAnalysis.intent}, '') <> ''
          and later_analysis.intent = ${conversationAnalysis.intent})))`;
}

/** Adds a row's counts to its group's. */
function addCounts<K>(map: Map<K, Counts>, key: K, counts: Counts) {
  const current = map.get(key) ?? {
    analyzed: 0,
    finished: 0,
    pending: 0,
    aiResolved: 0,
  };
  current.analyzed += counts.analyzed;
  current.finished += counts.finished;
  current.pending += counts.pending;
  current.aiResolved += counts.aiResolved;
  map.set(key, current);
}

const countWhere = (condition: SQL) =>
  sql<number>`(count(*) filter (where ${condition}))::int`;

/** Over the settled finished conversations; null while there are none. */
const rate = (counts: Counts) => {
  const settled = counts.finished - counts.pending;
  return settled > 0 ? counts.aiResolved / settled : null;
};

export async function getResolutionReport(
  workspaceId: string,
  days: OverviewPeriod,
  filter: { agentId?: string; channel?: ResolutionChannel } = {},
  now: Date = new Date(),
) {
  const { from, until } = periodWindow(days, now);
  // Quiet since before this: the return window is over.
  const settledBefore = new Date(now.getTime() - CAME_BACK_DAYS * DAY_MS);
  // Stored times are UTC wall times (`timestamp`).
  const settled = sql`${conversation.lastMessageAt}
    < (${settledBefore.toISOString()}::timestamptz at time zone 'UTC')`;
  // The checks a resolution needs: settled and resolved.
  const checked = sql`${conversationAnalysis.outcome} = 'resolved' and ${settled}`;
  // `is true`: an unrated conversation (null) is not unhappy.
  const unhappy = sql`(${conversationAnalysis.sentiment} = 'negative'
    or ${conversation.csatRating} = 'down'
    or exists (select 1 from ${messageFeedback}
      where ${messageFeedback.conversationId} = ${conversation.id}
        and ${messageFeedback.workspaceId} = ${conversation.workspaceId}
        and ${messageFeedback.rating} = 'down')) is true`;

  // Each conversation's checks, computed once; only a settled resolved
  // conversation needs them.
  const scored = db.$with("scored").as(
    db
      .select({
        agentId: conversation.agentId,
        channel: conversation.channel,
        outcome: conversationAnalysis.outcome,
        settled: sql<boolean>`${settled}`.as("settled"),
        checked: sql<boolean>`${checked}`.as("checked"),
        humanTookPart: sql<boolean>`case when ${checked}
          then ${humanTookPartSql(conversation.id)} else false end`.as(
          "human_took_part",
        ),
        unhappy: sql<boolean>`case when ${checked}
          then ${unhappy} else false end`.as("unhappy"),
        cameBack: sql<boolean>`case when ${checked}
          then ${cameBackSql()} else false end`.as("came_back"),
      })
      .from(conversationAnalysis)
      .innerJoin(
        conversation,
        and(
          eq(conversation.id, conversationAnalysis.conversationId),
          eq(conversation.workspaceId, conversationAnalysis.workspaceId),
        ),
      )
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          filter.agentId ? eq(conversation.agentId, filter.agentId) : undefined,
          filter.channel
            ? eq(conversation.channel, filter.channel)
            : ne(conversation.channel, "playground"),
          gte(conversation.createdAt, from),
          lt(conversation.createdAt, until),
          isNotNull(conversationAnalysis.outcome),
        ),
      ),
  );
  const notByPerson = sql`not ${scored.humanTookPart}`;
  const content = sql`${notByPerson} and not ${scored.unhappy}`;

  const [rows, agents] = await Promise.all([
    db
      .with(scored)
      .select({
        agentId: scored.agentId,
        channel: scored.channel,
        outcome: scored.outcome,
        conversations: sql<number>`count(*)::int`,
        pending: countWhere(
          sql`${scored.outcome} <> 'ongoing' and not ${scored.settled}`,
        ),
        // Resolved, but not by the AI alone, each counted under its first
        // reason in this order.
        humanTookPart: countWhere(sql`${scored.humanTookPart}`),
        unhappy: countWhere(sql`${notByPerson} and ${scored.unhappy}`),
        cameBack: countWhere(sql`${content} and ${scored.cameBack}`),
        aiResolved: countWhere(
          sql`${scored.checked} and ${content} and not ${scored.cameBack}`,
        ),
      })
      .from(scored)
      .groupBy(scored.agentId, scored.channel, scored.outcome),
    listWorkspaceAgents(workspaceId),
  ]);

  const outcomes = Object.fromEntries(
    CONVERSATION_OUTCOMES.map((outcome) => [outcome, 0]),
  ) as Record<ConversationOutcome, number>;
  const excluded = { humanTookPart: 0, unhappy: 0, cameBack: 0 };
  const totals: Counts = {
    analyzed: 0,
    finished: 0,
    pending: 0,
    aiResolved: 0,
  };
  const byChannel = new Map<Channel, Counts>();
  const byAgent = new Map<string, Counts>();
  for (const row of rows) {
    if (!row.outcome) continue;
    const counts: Counts = {
      analyzed: row.conversations,
      finished: row.outcome === "ongoing" ? 0 : row.conversations,
      pending: row.pending,
      aiResolved: row.aiResolved,
    };
    outcomes[row.outcome] += row.conversations;
    excluded.humanTookPart += row.humanTookPart;
    excluded.unhappy += row.unhappy;
    excluded.cameBack += row.cameBack;
    addCounts(byChannel, row.channel, counts);
    addCounts(byAgent, row.agentId, counts);
    totals.analyzed += counts.analyzed;
    totals.finished += counts.finished;
    totals.pending += counts.pending;
    totals.aiResolved += counts.aiResolved;
  }

  const agentNames = new Map(agents.map((row) => [row.id, row.name]));
  return {
    period: { days, from, until, timeZone: "UTC" as const },
    filter: {
      agentId: filter.agentId ?? null,
      channel: filter.channel ?? null,
    },
    agents,
    totals: { ...totals, rate: rate(totals), outcomes, excluded },
    // Most finished conversations first.
    byChannel: [...byChannel]
      .map(([channel, counts]) => ({ channel, ...counts, rate: rate(counts) }))
      .sort(
        (a, b) => b.finished - a.finished || a.channel.localeCompare(b.channel),
      ),
    byAgent: [...byAgent]
      .map(([agentId, counts]) => ({
        agentId,
        name: agentNames.get(agentId) ?? "",
        ...counts,
        rate: rate(counts),
      }))
      .sort((a, b) => b.finished - a.finished || a.name.localeCompare(b.name)),
  };
}

export type ResolutionReport = Awaited<ReturnType<typeof getResolutionReport>>;
