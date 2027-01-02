/**
 * Workspace Home and Analytics overview (issue #89): setup progress and a few real numbers
 * for a period, each from an existing table, every query scoped by the
 * workspace id from the route. Nothing is cached.
 *
 * Periods are whole UTC days (today plus the N-1 days before it, up to the
 * end of today). There is no workspace time zone in the schema yet, and the
 * AI reply quota the API enforces also counts by UTC calendar month, so UTC
 * keeps the numbers consistent with each other.
 */
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  ne,
  sql,
} from "@workspace/db";
import {
  agent,
  agentWidgetEmbed,
  appointmentRequest,
  auditEvent,
  channelConnection,
  contact,
  conversation,
  conversationAnalysis,
  dataSource,
  lead,
  message,
  organization,
  unresolvedInquiry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { resolveTimeZone } from "@workspace/shared/utils";

import { getMonthlyMessageQuota } from "../billing/entitlements";
import { isKnowledgeRefusal } from "../chat/degraded";
import { getSlaReport } from "../inbox/sla";
import { getChatsKeptFrom } from "../privacy/retention";
import { zonedDay } from "./performance";

/**
 * Stored quota-exceeded notices are not AI replies (see
 * countMonthlyUsage). The literal comes first: the worker bundles
 * this module (issue #512), and its build check reads `from '...'` as an
 * import.
 */
const notQuotaNotice = sql`'true' is distinct from (${message.metadata}->>'quotaExceeded')`;

export const OVERVIEW_PERIODS = [7, 30, 90] as const;
export type OverviewPeriod = (typeof OVERVIEW_PERIODS)[number];

/** Handoff transitions that put a human on the conversation. */
const HANDOFF_ACTIONS = [
  "conversation.escalate",
  "conversation.external_escalate",
  "conversation.takeover",
];

const ATTENTION_LIMIT = 5;
/** As much of a message as one line of Home can show. */
const PREVIEW_CHARS = 200;
/** Issue #477: topics and follow-up rows shown on Analytics. */
const TOPICS_LIMIT = 5;
const FOLLOW_UP_LIMIT = 10;
/** Most analysed conversations one CSV export lists. */
export const EXPORT_CONVERSATIONS_LIMIT = 5000;
/** Failed WhatsApp sends older than this are not surfaced on Home. */
const FAILED_SEND_WINDOW_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** `YYYY-MM-DD` (UTC) of a date. */
export const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * The period as [from, until): from the first day's UTC midnight to the end
 * of today (UTC), plus its day keys, oldest first. Today is still running,
 * so a delta compares a partial last day with a full previous window.
 */
export function periodWindow(days: number, now: Date = new Date()) {
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const from = new Date(today - (days - 1) * DAY_MS);
  const until = new Date(today + DAY_MS);
  const keys = Array.from({ length: days }, (_, i) =>
    utcDay(new Date(from.getTime() + i * DAY_MS)),
  );
  // The equal window right before: [previousFrom, from).
  const previousFrom = new Date(from.getTime() - days * DAY_MS);
  return { from, until, keys, previousFrom };
}

/**
 * When a widget conversation last started ("a visitor used the widget";
 * where it was last loaded from lives in `agent_widget_embed`).
 */
export async function getLastWidgetConversationAt(
  workspaceId: string,
  agentId?: string,
): Promise<Date | null> {
  const [latest] = await db
    .select({ createdAt: conversation.createdAt })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        agentId ? eq(conversation.agentId, agentId) : undefined,
        eq(conversation.channel, "widget"),
      ),
    )
    .orderBy(desc(conversation.createdAt))
    .limit(1);
  return latest?.createdAt ?? null;
}

/**
 * Setup progress for one agent: the first published one, else the first
 * created, so the steps never mix signals from different agents.
 */
async function getSetup(workspaceId: string) {
  const agents = await db
    .select({
      id: agent.id,
      name: agent.name,
      published: sql<boolean>`${agent.currentReleaseId} is not null`,
    })
    .from(agent)
    .where(eq(agent.workspaceId, workspaceId))
    .orderBy(agent.createdAt, agent.id);
  const focus = agents.find((a) => a.published) ?? agents[0] ?? null;
  if (!focus) {
    return {
      agentCount: 0,
      agent: null,
      knowledge: { ready: 0, processing: 0 },
      previewed: false,
      published: false,
      widgetSeenAt: null,
      widgetOrigin: null,
      firstConversationAt: null,
      whatsappConnected: false,
    };
  }

  const [
    [knowledge],
    [preview],
    widgetSeenAt,
    [whatsapp],
    [embed],
    [firstConversation],
  ] = await Promise.all([
    db
      .select({
        ready: sql<number>`(count(*) filter (where ${dataSource.status} = 'ready'))::int`,
        processing: sql<number>`(count(*) filter (where ${dataSource.status} in ('pending', 'indexing')))::int`,
      })
      .from(dataSource)
      .where(
        and(
          eq(dataSource.workspaceId, workspaceId),
          eq(dataSource.agentId, focus.id),
        ),
      ),
    db
      .select({ id: conversation.id })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          eq(conversation.agentId, focus.id),
          eq(conversation.channel, "playground"),
        ),
      )
      .limit(1),
    getLastWidgetConversationAt(workspaceId, focus.id),
    // A live WhatsApp number answered by this agent (test numbers do not
    // count: no customer reaches them).
    db
      .select({ id: channelConnection.id })
      .from(channelConnection)
      .where(
        and(
          eq(channelConnection.workspaceId, workspaceId),
          eq(channelConnection.agentId, focus.id),
          eq(channelConnection.status, "connected"),
          eq(channelConnection.sandbox, false),
          // Without credentials the webhook cannot accept its messages.
          isNotNull(channelConnection.accessTokenEncrypted),
          isNotNull(channelConnection.appSecretEncrypted),
        ),
      )
      .limit(1),
    // The widget loaded on an allowed site ("installed"); one row per agent.
    db
      .select({ origin: agentWidgetEmbed.origin })
      .from(agentWidgetEmbed)
      .where(eq(agentWidgetEmbed.agentId, focus.id))
      .limit(1),
    // The first real conversation, on any channel but the playground.
    db
      .select({ createdAt: conversation.createdAt })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          eq(conversation.agentId, focus.id),
          ne(conversation.channel, "playground"),
        ),
      )
      .orderBy(asc(conversation.createdAt))
      .limit(1),
  ]);
  return {
    agentCount: agents.length,
    agent: { id: focus.id, name: focus.name },
    knowledge: {
      ready: knowledge?.ready ?? 0,
      processing: knowledge?.processing ?? 0,
    },
    previewed: Boolean(preview),
    published: focus.published,
    widgetSeenAt,
    widgetOrigin: embed?.origin ?? null,
    firstConversationAt: firstConversation?.createdAt ?? null,
    whatsappConnected: Boolean(whatsapp),
  };
}

/**
 * Every count of one window [from, until): conversations by UTC day and
 * channel (handoffs attributed to the day the conversation started, so Home
 * and Analytics agree, and only those made before the window ends, so a
 * later handoff never rewrites a past window), leads, appointment requests
 * and AI replies.
 */
export async function getPeriodNumbers(
  workspaceId: string,
  from: Date,
  until: Date,
  agentId?: string,
) {
  const handedOff = sql<boolean>`exists (select 1 from ${auditEvent}
    where ${auditEvent.workspaceId} = ${workspaceId}
      and ${auditEvent.resourceType} = 'conversation'
      and ${auditEvent.resourceId} = ${conversation.id}
      and ${inArray(auditEvent.action, HANDOFF_ACTIONS)}
      and ${lt(auditEvent.createdAt, until)})`;

  const [rows, [leads], [appointments], [replies]] = await Promise.all([
    db
      .select({
        day: sql<string>`to_char(date_trunc('day', ${conversation.createdAt}), 'YYYY-MM-DD')`,
        channel: conversation.channel,
        conversations: sql<number>`count(*)::int`,
        handedOff: sql<number>`(count(*) filter (where ${handedOff}))::int`,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          agentId ? eq(conversation.agentId, agentId) : undefined,
          ne(conversation.channel, "playground"),
          gte(conversation.createdAt, from),
          lt(conversation.createdAt, until),
        ),
      )
      .groupBy(sql`1`, conversation.channel),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(lead)
      .where(
        and(
          eq(lead.workspaceId, workspaceId),
          agentId ? eq(lead.agentId, agentId) : undefined,
          gte(lead.createdAt, from),
          lt(lead.createdAt, until),
        ),
      ),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(appointmentRequest)
      .where(
        and(
          eq(appointmentRequest.workspaceId, workspaceId),
          agentId ? eq(appointmentRequest.agentId, agentId) : undefined,
          gte(appointmentRequest.createdAt, from),
          lt(appointmentRequest.createdAt, until),
        ),
      ),
    db
      .select({
        total: sql<number>`count(*)::int`,
        refused: sql<number>`(count(*) filter (where ${isKnowledgeRefusal}))::int`,
        // Completed model replies only (issue #102): they record their
        // credits and cost. Static notices (handoff, out-of-hours, refusal
        // texts) ran no model and count neither credits nor replies here.
        modelReplies: sql<number>`(count(*) filter (where jsonb_typeof(${message.metadata}->'creditMultiplier') = 'number'))::int`,
        costUsd: sql<number>`coalesce(sum(case when jsonb_typeof(${message.metadata}->'creditMultiplier') = 'number' and jsonb_typeof(${message.metadata}->'estimatedCostUsd') = 'number' then (${message.metadata}->>'estimatedCostUsd')::numeric else 0 end), 0)::float8`,
        credits: sql<number>`coalesce(sum(case when jsonb_typeof(${message.metadata}->'creditMultiplier') = 'number' then (${message.metadata}->>'creditMultiplier')::numeric else 0 end), 0)::int`,
      })
      .from(message)
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          agentId ? eq(conversation.agentId, agentId) : undefined,
          ne(conversation.channel, "playground"),
          eq(message.senderType, "agent"),
          notQuotaNotice,
          gte(message.createdAt, from),
          lt(message.createdAt, until),
        ),
      ),
  ]);

  return {
    rows,
    totals: {
      conversations: rows.reduce((sum, row) => sum + row.conversations, 0),
      handedOff: rows.reduce((sum, row) => sum + row.handedOff, 0),
      leads: leads?.count ?? 0,
      appointments: appointments?.count ?? 0,
      aiReplies: replies?.total ?? 0,
      unanswered: replies?.refused ?? 0,
      aiModelReplies: replies?.modelReplies ?? 0,
      aiCostUsd: replies?.costUsd ?? 0,
      aiCredits: replies?.credits ?? 0,
    },
  };
}

/**
 * Visitor ratings given in the window, counted by when the rating was given
 * (`csatAt`), not when the conversation started: a rating comes after the
 * conversation is resolved, possibly days later.
 */
async function getCsat(
  workspaceId: string,
  from: Date,
  until: Date,
  agentId?: string,
) {
  const [row] = await db
    .select({
      up: sql<number>`(count(*) filter (where ${conversation.csatRating} = 'up'))::int`,
      down: sql<number>`(count(*) filter (where ${conversation.csatRating} = 'down'))::int`,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        agentId ? eq(conversation.agentId, agentId) : undefined,
        ne(conversation.channel, "playground"),
        isNotNull(conversation.csatRating),
        gte(conversation.csatAt, from),
        lt(conversation.csatAt, until),
      ),
    );
  return { up: row?.up ?? 0, down: row?.down ?? 0 };
}

/** Real (non-playground) conversations of the workspace, maybe one agent's. */
function conversationScope(workspaceId: string, agentId?: string) {
  return and(
    eq(conversation.workspaceId, workspaceId),
    agentId ? eq(conversation.agentId, agentId) : undefined,
    ne(conversation.channel, "playground"),
  );
}

/** The analysis row of a conversation of the same workspace. */
const analysisJoin = and(
  eq(conversation.id, conversationAnalysis.conversationId),
  eq(conversation.workspaceId, conversationAnalysis.workspaceId),
);

/**
 * Issue #477: the sentiment split and top topics of the conversations that
 * started in the window (as the conversation count), and the conversations
 * still needing a follow-up that were active in it and are not resolved.
 */
export async function getInsights(
  workspaceId: string,
  from: Date,
  until: Date,
  agentId?: string,
) {
  const scope = conversationScope(workspaceId, agentId);
  const started = and(
    scope,
    gte(conversation.createdAt, from),
    lt(conversation.createdAt, until),
    isNotNull(conversationAnalysis.analyzedAt),
  );
  const count = sql<number>`count(*)::int`;
  const [[split], topics, followUp] = await Promise.all([
    db
      .select({
        analyzed: count,
        positive: sql<number>`(count(*) filter (where ${conversationAnalysis.sentiment} = 'positive'))::int`,
        neutral: sql<number>`(count(*) filter (where ${conversationAnalysis.sentiment} = 'neutral'))::int`,
        negative: sql<number>`(count(*) filter (where ${conversationAnalysis.sentiment} = 'negative'))::int`,
      })
      .from(conversationAnalysis)
      .innerJoin(conversation, analysisJoin)
      .where(started),
    db
      .select({
        topic: sql<string>`${conversationAnalysis.topic}`,
        conversations: count,
      })
      .from(conversationAnalysis)
      .innerJoin(conversation, analysisJoin)
      .where(
        and(
          started,
          isNotNull(conversationAnalysis.topic),
          ne(conversationAnalysis.topic, ""),
        ),
      )
      .groupBy(conversationAnalysis.topic)
      .orderBy(desc(count), asc(conversationAnalysis.topic))
      .limit(TOPICS_LIMIT),
    db
      .select({
        id: conversation.id,
        title: conversation.title,
        contactName: contact.name,
        topic: conversationAnalysis.topic,
        intent: conversationAnalysis.intent,
        sentiment: conversationAnalysis.sentiment,
        lastMessageAt: conversation.lastMessageAt,
        total: sql<number>`(count(*) over ())::int`,
      })
      .from(conversationAnalysis)
      .innerJoin(conversation, analysisJoin)
      .leftJoin(
        contact,
        and(
          eq(contact.id, conversation.contactId),
          eq(contact.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          scope,
          eq(conversationAnalysis.needsFollowUp, true),
          ne(conversation.status, "closed"),
          gte(conversation.lastMessageAt, from),
          lt(conversation.lastMessageAt, until),
        ),
      )
      .orderBy(desc(conversation.lastMessageAt), desc(conversation.id))
      .limit(FOLLOW_UP_LIMIT),
  ]);
  return {
    sentiment: {
      analyzed: split?.analyzed ?? 0,
      positive: split?.positive ?? 0,
      neutral: split?.neutral ?? 0,
      negative: split?.negative ?? 0,
    },
    topics,
    followUp: withTotal(followUp),
  };
}

/**
 * Issue #477: the analysed conversations that started in the window, one
 * row each with every extracted value, newest first (the CSV export).
 */
export async function listAnalyzedConversations(
  workspaceId: string,
  from: Date,
  until: Date,
  agentId?: string,
) {
  return db
    .select({
      id: conversation.id,
      createdAt: conversation.createdAt,
      channel: conversation.channel,
      status: conversation.status,
      priority: conversation.priority,
      sentiment: conversationAnalysis.sentiment,
      intent: conversationAnalysis.intent,
      topic: conversationAnalysis.topic,
      needsFollowUp: conversationAnalysis.needsFollowUp,
      fields: conversationAnalysis.fields,
    })
    .from(conversationAnalysis)
    .innerJoin(conversation, analysisJoin)
    .where(
      and(
        conversationScope(workspaceId, agentId),
        gte(conversation.createdAt, from),
        lt(conversation.createdAt, until),
        isNotNull(conversationAnalysis.analyzedAt),
      ),
    )
    .orderBy(desc(conversation.createdAt), desc(conversation.id))
    .limit(EXPORT_CONVERSATIONS_LIMIT);
}

/**
 * Whether the workspace still keeps the chats that started at `from`. A count
 * of what is left of an older window is not a comparison (#1177).
 */
export async function areChatsKeptSince(
  workspaceId: string,
  from: Date,
  now: Date,
) {
  const keptFrom = await getChatsKeptFrom(workspaceId, now);
  return keptFrom === null || from >= keptFrom;
}

/** The numbers of the equal window before, or null when not all are kept. */
async function getPreviousNumbers(
  workspaceId: string,
  { previousFrom, from }: ReturnType<typeof periodWindow>,
  now: Date,
  agentId?: string,
) {
  return (await areChatsKeptSince(workspaceId, previousFrom, now))
    ? getPeriodNumbers(workspaceId, previousFrom, from, agentId)
    : null;
}

async function getActivity(
  workspaceId: string,
  window: ReturnType<typeof periodWindow>,
  now: Date,
  agentId?: string,
) {
  const { from, until, keys } = window;
  const [current, previous, csat, insights, sla] = await Promise.all([
    getPeriodNumbers(workspaceId, from, until, agentId),
    getPreviousNumbers(workspaceId, window, now, agentId),
    getCsat(workspaceId, from, until, agentId),
    getInsights(workspaceId, from, until, agentId),
    getSlaReport(workspaceId, from, until, agentId),
  ]);

  const byDay = new Map<string, { conversations: number; handedOff: number }>();
  const byChannel = new Map<(typeof current.rows)[number]["channel"], number>();
  for (const row of current.rows) {
    const day = byDay.get(row.day) ?? { conversations: 0, handedOff: 0 };
    day.conversations += row.conversations;
    day.handedOff += row.handedOff;
    byDay.set(row.day, day);
    byChannel.set(
      row.channel,
      (byChannel.get(row.channel) ?? 0) + row.conversations,
    );
  }
  const series = keys.map((date) => ({
    date,
    conversations: byDay.get(date)?.conversations ?? 0,
    handedOff: byDay.get(date)?.handedOff ?? 0,
  }));
  // Busiest channel first; only channels with conversations in the period.
  const channels = [...byChannel]
    .map(([channel, conversations]) => ({ channel, conversations }))
    .sort(
      (a, b) =>
        b.conversations - a.conversations || a.channel.localeCompare(b.channel),
    );
  return {
    series,
    totals: current.totals,
    // The equal window right before this one, for deltas; null when its chats
    // are no longer kept.
    previousTotals: previous?.totals ?? null,
    channels,
    csat,
    insights,
    // Inbox SLA targets met and missed in the period (issue #521).
    sla,
  };
}

/** Rows plus the total behind them (`count(*) over ()`), in one query. */
function withTotal<T extends { total: number }>(rows: T[]) {
  return {
    count: rows[0]?.total ?? 0,
    items: rows.map(({ total: _total, ...item }) => item),
  };
}

async function getAttention(workspaceId: string, now: Date) {
  const total = sql<number>`(count(*) over ())::int`;
  // Appointments are "today" in their own zone (as the Appointments page
  // shows them): read the few days around now, then keep the local today.
  const nearFrom = new Date(now.getTime() - 2 * DAY_MS);
  const nearUntil = new Date(now.getTime() + 2 * DAY_MS);
  const [
    waiting,
    failedSends,
    failedSources,
    unanswered,
    newLeads,
    todayAppointments,
    appointmentRequests,
  ] = await Promise.all([
    db
      .select({
        id: conversation.id,
        title: conversation.title,
        contactName: contact.name,
        lastMessageAt: conversation.lastMessageAt,
        // Tells one guest from another, as in the inbox.
        lastCustomerMessage: sql<string | null>`(
          select left(m.content, ${PREVIEW_CHARS}) from ${message} m
          where m.conversation_id = ${conversation.id}
            and m.sender_type = 'visitor'
          order by m.created_at desc, m.id desc limit 1)`,
        total,
      })
      .from(conversation)
      .leftJoin(
        contact,
        and(
          eq(contact.id, conversation.contactId),
          eq(contact.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          eq(conversation.status, "waiting"),
          // Same scope as the inbox list: playground threads are tests.
          ne(conversation.channel, "playground"),
        ),
      )
      // Longest wait first: the row that must not fall off the short list.
      .orderBy(asc(conversation.lastMessageAt), asc(conversation.id))
      .limit(ATTENTION_LIMIT),
    db
      .select({
        messageId: message.id,
        conversationId: message.conversationId,
        contactName: contact.name,
        createdAt: message.createdAt,
        total,
      })
      .from(message)
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .leftJoin(
        contact,
        and(
          eq(contact.id, conversation.contactId),
          eq(contact.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          eq(conversation.channel, "whatsapp"),
          eq(message.deliveryStatus, "failed"),
          gte(
            message.createdAt,
            new Date(now.getTime() - FAILED_SEND_WINDOW_DAYS * DAY_MS),
          ),
        ),
      )
      .orderBy(desc(message.createdAt), desc(message.id))
      .limit(ATTENTION_LIMIT),
    db
      .select({
        id: dataSource.id,
        name: dataSource.name,
        agentId: dataSource.agentId,
        agentName: agent.name,
        total,
      })
      .from(dataSource)
      .innerJoin(
        agent,
        and(
          eq(agent.id, dataSource.agentId),
          eq(agent.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(dataSource.workspaceId, workspaceId),
          eq(dataSource.status, "failed"),
        ),
      )
      .orderBy(desc(dataSource.updatedAt), desc(dataSource.id))
      .limit(ATTENTION_LIMIT),
    // Issue #90: open questions the agents could not answer, most asked first.
    db
      .select({
        id: unresolvedInquiry.id,
        question: unresolvedInquiry.sampleQuestion,
        occurrenceCount: unresolvedInquiry.occurrenceCount,
        agentId: unresolvedInquiry.agentId,
        agentName: agent.name,
        total,
      })
      .from(unresolvedInquiry)
      .innerJoin(
        agent,
        and(
          eq(agent.id, unresolvedInquiry.agentId),
          eq(agent.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(unresolvedInquiry.workspaceId, workspaceId),
          eq(unresolvedInquiry.status, "open"),
        ),
      )
      .orderBy(
        desc(unresolvedInquiry.occurrenceCount),
        desc(unresolvedInquiry.lastSeenAt),
        desc(unresolvedInquiry.id),
      )
      .limit(ATTENTION_LIMIT),
    // Issue #291: leads nobody has contacted yet, newest first.
    db
      .select({
        id: lead.id,
        conversationId: lead.conversationId,
        name: lead.name,
        phone: lead.phone,
        email: lead.email,
        createdAt: lead.createdAt,
        total,
      })
      .from(lead)
      .where(and(eq(lead.workspaceId, workspaceId), eq(lead.status, "new")))
      .orderBy(desc(lead.createdAt), desc(lead.id))
      .limit(ATTENTION_LIMIT),
    // Issue #291: agreed appointments around today (filtered below). One
    // that waits for the team, a moved one too, is under the requests instead.
    db
      .select({
        id: appointmentRequest.id,
        conversationId: appointmentRequest.conversationId,
        service: appointmentRequest.service,
        startsAt: sql<Date>`${appointmentTime}`.mapWith(
          appointmentRequest.requestedAt,
        ),
        timezone: appointmentRequest.timezone,
        workspaceTimeZone: organization.timeZone,
        status: appointmentRequest.status,
        contactName: contact.name,
      })
      .from(appointmentRequest)
      .leftJoin(
        organization,
        eq(organization.id, appointmentRequest.workspaceId),
      )
      .leftJoin(
        contact,
        and(
          eq(contact.id, appointmentRequest.contactId),
          eq(contact.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(appointmentRequest.workspaceId, workspaceId),
          eq(appointmentRequest.status, "confirmed"),
          sql`${appointmentTime} >= ${nearFrom.toISOString()}::timestamptz`,
          sql`${appointmentTime} < ${nearUntil.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(appointmentTime, appointmentRequest.id)
      .limit(NEAR_APPOINTMENTS_LIMIT),
    // Issue #1054: requests for any day that nobody has answered, and moved
    // appointments nobody has confirmed: what the Appointments page lists as
    // "To confirm". Times still ahead first (soonest first), then no time, then
    // times that passed (latest first), so old ones never push out one the team
    // can still keep.
    db
      .select({
        id: appointmentRequest.id,
        conversationId: appointmentRequest.conversationId,
        service: appointmentRequest.service,
        startsAt: sql<Date | null>`${appointmentTime}`.mapWith(
          appointmentRequest.requestedAt,
        ),
        requestedTimeText: appointmentRequest.requestedTimeText,
        timezone: appointmentRequest.timezone,
        workspaceTimeZone: organization.timeZone,
        contactName: contact.name,
        total,
      })
      .from(appointmentRequest)
      .leftJoin(
        organization,
        eq(organization.id, appointmentRequest.workspaceId),
      )
      .leftJoin(
        contact,
        and(
          eq(contact.id, appointmentRequest.contactId),
          eq(contact.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(appointmentRequest.workspaceId, workspaceId),
          inArray(appointmentRequest.status, ["requested", "rescheduled"]),
        ),
      )
      .orderBy(
        sql`case when ${appointmentTime} >= ${now.toISOString()}::timestamptz then ${appointmentTime} end asc nulls last`,
        sql`${appointmentTime} desc nulls first`,
        desc(appointmentRequest.createdAt),
        desc(appointmentRequest.id),
      )
      .limit(ATTENTION_LIMIT),
  ]);
  return {
    waiting: withTotal(waiting),
    failedWhatsApp: withTotal(failedSends),
    failedSources: withTotal(failedSources),
    unanswered: withTotal(unanswered),
    newLeads: withTotal(newLeads),
    todayAppointments: appointmentsToday(todayAppointments, now),
    appointmentRequests: withTotal(
      appointmentRequests.map(({ workspaceTimeZone, ...row }) => ({
        ...row,
        timezone: resolveTimeZone(row.timezone, workspaceTimeZone),
      })),
    ),
  };
}

/** Enough rows to cover any workspace's appointments in four days. */
const NEAR_APPOINTMENTS_LIMIT = 500;

/** The appointment's effective time: confirmed, else requested. */
const appointmentTime = sql<string>`coalesce(${appointmentRequest.confirmedAt}, ${appointmentRequest.requestedAt})`;

/**
 * Today's appointments, each judged in its own display zone (the stored
 * zone when valid, else the workspace's, as on the Appointments page).
 */
export function appointmentsToday<
  T extends {
    startsAt: Date | string;
    timezone: string;
    workspaceTimeZone: string | null;
  },
>(rows: readonly T[], now: Date) {
  const today = rows
    .map(({ workspaceTimeZone, ...row }) => ({
      ...row,
      startsAt: new Date(row.startsAt),
      timezone: resolveTimeZone(row.timezone, workspaceTimeZone),
    }))
    .filter(
      (row) =>
        zonedDay(row.startsAt, row.timezone) === zonedDay(now, row.timezone),
    );
  return { count: today.length, items: today.slice(0, ATTENTION_LIMIT) };
}

/**
 * The workspace's agents (id and name, oldest first): the Analytics agent
 * filter's options, and the check that a filtered agent is this workspace's.
 */
export async function listWorkspaceAgents(workspaceId: string) {
  return db
    .select({ id: agent.id, name: agent.name })
    .from(agent)
    .where(eq(agent.workspaceId, workspaceId))
    .orderBy(agent.createdAt, agent.id);
}

/** The agents the team has switched off: customers' messages wait for a person. */
async function listPausedAgents(workspaceId: string) {
  return db
    .select({ id: agent.id, name: agent.name })
    .from(agent)
    .where(and(eq(agent.workspaceId, workspaceId), eq(agent.status, "paused")))
    .orderBy(agent.createdAt, agent.id);
}

/**
 * Home and Analytics numbers. With `agentId` (issue #105) the period numbers
 * (totals, series, channels, CSAT) count that agent's conversations only;
 * setup, attention and the quota stay workspace-wide. The caller checks the
 * agent belongs to the workspace (every query is workspace-scoped anyway).
 */
export async function getWorkspaceOverview(
  workspaceId: string,
  days: OverviewPeriod,
  now: Date = new Date(),
  agentId?: string,
) {
  const window = periodWindow(days, now);
  const [setup, activity, attention, quota, agents, pausedAgents] =
    await Promise.all([
      getSetup(workspaceId),
      getActivity(workspaceId, window, now, agentId),
      getAttention(workspaceId, now),
      getMonthlyMessageQuota(workspaceId, now),
      listWorkspaceAgents(workspaceId),
      listPausedAgents(workspaceId),
    ]);
  return {
    period: {
      days,
      from: window.from,
      until: window.until,
      previousFrom: window.previousFrom,
      timeZone: "UTC" as const,
    },
    filter: { agentId: agentId ?? null },
    agents,
    pausedAgents,
    setup,
    ...activity,
    // What the API enforces: AI credits used this UTC calendar month.
    aiReplyQuota: quota,
    attention,
  };
}

export type WorkspaceOverview = Awaited<
  ReturnType<typeof getWorkspaceOverview>
>;

/**
 * Per-agent numbers for the Agents list (#287): conversations, AI replies
 * and unanswered (refusals) in the period, plus the last real conversation.
 * The playground never counts; every agent in the workspace is listed.
 */
export async function getAgentStats(workspaceId: string, days: number) {
  const { from, until } = periodWindow(days);
  const inPeriod = (
    column: typeof conversation.createdAt | typeof message.createdAt,
  ) => and(gte(column, from), lt(column, until));

  const [agents, conversations, replies] = await Promise.all([
    db
      .select({ agentId: agent.id })
      .from(agent)
      .where(eq(agent.workspaceId, workspaceId)),
    db
      .select({
        agentId: conversation.agentId,
        conversations: sql<number>`(count(*) filter (where ${inPeriod(conversation.createdAt)}))::int`,
        lastConversationAt:
          sql<Date | null>`max(${conversation.createdAt})`.mapWith(
            conversation.createdAt,
          ),
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          ne(conversation.channel, "playground"),
        ),
      )
      .groupBy(conversation.agentId),
    db
      .select({
        agentId: conversation.agentId,
        aiReplies: sql<number>`count(*)::int`,
        unanswered: sql<number>`(count(*) filter (where ${isKnowledgeRefusal}))::int`,
      })
      .from(message)
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          ne(conversation.channel, "playground"),
          eq(message.senderType, "agent"),
          notQuotaNotice,
          inPeriod(message.createdAt),
        ),
      )
      .groupBy(conversation.agentId),
  ]);

  const byConversation = new Map(conversations.map((r) => [r.agentId, r]));
  const byReply = new Map(replies.map((r) => [r.agentId, r]));
  return agents.map(({ agentId }) => {
    const convo = byConversation.get(agentId);
    const reply = byReply.get(agentId);
    const last = convo?.lastConversationAt;
    return {
      agentId,
      conversations: convo?.conversations ?? 0,
      aiReplies: reply?.aiReplies ?? 0,
      unanswered: reply?.unanswered ?? 0,
      lastConversationAt: last ? new Date(last).toISOString() : null,
    };
  });
}
