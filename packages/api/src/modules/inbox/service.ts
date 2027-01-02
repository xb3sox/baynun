/**
 * Built-in inbox (issue #55). Every query is scoped by the workspace id from
 * the route; handling changes (takeover, resume AI, resolve, reopen) go only
 * through the handoff state machine in `../escalation/handoff`.
 */
import { createHash } from "node:crypto";

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "@workspace/db";
import {
  agent,
  appointmentRequest,
  cannedResponse,
  contact,
  conversation,
  conversationLabel,
  customStatus,
  label,
  lead,
  member,
  message,
  notification,
  notificationRead,
  team,
  teamMember,
  user,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { withoutRuleLabel } from "../analysis/settings";
import { recordAuditEvent } from "../audit/service";
import { staffReplyEnvelope } from "../channels/email/outbound";
import { resetMetaDelivery } from "../channels/meta/outbound";
import { isMetaChannel } from "../channels/meta/secrets";
import { getMetaThreadState } from "../channels/meta/window";
import { deliverPendingChannelReplies } from "../channels/push";
import { resetTelegramDelivery } from "../channels/telegram/outbound";
import { MAX_TELEGRAM_CAPTION_CHARS } from "../channels/telegram/parse";
import { VISITOR_VISIBLE_SENDER_TYPES } from "../chat/service";
import { transitionConversation } from "../escalation/handoff";
import { WAIT_START_SYSTEM_MESSAGES } from "../escalation/system-messages";
import {
  checkWhatsAppSendPolicy,
  POLICY_MESSAGES,
  sendWhatsAppMessage,
} from "../whatsapp/outbox";
import { findTemplate, renderTemplateBody } from "../whatsapp/templates";
import { getWhatsAppThreadState } from "../whatsapp/window";
import {
  alertAssignment,
  clearAnsweredAlerts,
  readConversationAlerts,
  unreadConversationAlertId,
  visibleAlerts,
} from "./alerts";
import { autoAssignInTeam, openConversationCount } from "./assignment";
import { assertNoReplyCollision } from "./collision";
import { toExportCsv, toExportJson } from "./export-format";
import {
  assertAssignableMember,
  assertLabel,
  assertTeam,
  INBOX_ONLY_FROM,
  ROUTABLE_STATUSES,
  STORED_READ_CHANNELS,
} from "./guards";
import { threadConversationIds } from "./merged-threads";
import { attachSla } from "./sla";
import { enrichThreadMessages, ticketLinks } from "./thread";
import {
  messageTranslationsFor,
  storeReplyOriginal,
  translateStaffReply,
} from "./translation";
import { isLastMessageUnanswered } from "./unanswered";

import type { AuditTx } from "../audit/service";
import type { TelegramReplyExtras } from "../channels/telegram/outbound";
import type { HandoffEvent } from "../escalation/handoff";
import type { WhatsAppPolicyCode } from "../whatsapp/outbox";
import type { ReplyCollisionCheck } from "./collision";
import type { TranslatedReply } from "./translation";
import type { SQL } from "@workspace/db";

type ConversationRow = typeof conversation.$inferSelect;
type MessageRow = typeof message.$inferSelect;

/** Who acts, plus request metadata for the audit trail. */
export interface InboxActor {
  workspaceId: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

function notFound(what = "Conversation"): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: `${what} not found`,
  });
}

function invalidCursor(): HttpException {
  return new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
    code: "inbox.invalid_cursor",
    message: "Invalid pagination cursor",
  });
}

/** `action` is `<resourceType>.<verb>`, e.g. `conversation.assign`. */
function audit(
  actor: InboxActor,
  action: `${"conversation" | "label" | "canned_response" | "notification" | "member" | "agent"}.${string}`,
  resourceId: string,
  diff: Record<string, unknown>,
  tx?: AuditTx,
) {
  return recordAuditEvent(
    {
      workspaceId: actor.workspaceId,
      actorType: "user",
      actorId: actor.userId,
      action,
      resourceType: action.slice(0, action.indexOf(".")),
      resourceId,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
      diff,
    },
    tx,
  );
}

// ---------------------------------------------------------------------------
// Cursors. Timestamps travel as Postgres text so microsecond precision
// (clock_timestamp()) survives the round trip; a JS Date would truncate to ms
// and make pages overlap or skip.
// ---------------------------------------------------------------------------

interface ConversationCursor {
  /**
   * The last row was a waiting one: `at` is when its wait started. Otherwise
   * `at` is its last activity.
   */
  waiting: boolean;
  pinned: boolean;
  at: string;
  id: string;
}

interface MessageCursor {
  at: string;
  id: string;
}

const TIMESTAMP_TEXT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;

/** Shape and calendar check, so a bad cursor is a 422 and not a cast error. */
function isTimestampText(value: string): boolean {
  if (!TIMESTAMP_TEXT.test(value)) return false;
  const iso = `${value.slice(0, 19).replace(" ", "T")}.000Z`;
  const date = new Date(iso);
  // Year 0 is valid in JS but not in Postgres.
  return (
    !Number.isNaN(date.getTime()) &&
    date.getUTCFullYear() >= 1 &&
    date.toISOString() === iso
  );
}

function encodeCursor(value: ConversationCursor | MessageCursor): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function decodeCursor(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    );
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  throw invalidCursor();
}

function decodeMessageCursor(raw: string): MessageCursor {
  const value = decodeCursor(raw);
  if (
    typeof value.at !== "string" ||
    !isTimestampText(value.at) ||
    typeof value.id !== "string"
  ) {
    throw invalidCursor();
  }
  return { at: value.at, id: value.id };
}

function decodeConversationCursor(raw: string): ConversationCursor {
  const value = decodeCursor(raw);
  if (typeof value.pinned !== "boolean") throw invalidCursor();
  return {
    // A cursor from before #1058 has no `waiting`: it goes on after them.
    waiting: value.waiting === true,
    pinned: value.pinned,
    ...decodeMessageCursor(raw),
  };
}

// ---------------------------------------------------------------------------
// Conversation list / detail
// ---------------------------------------------------------------------------

const lastVisibleMessage = (
  column: string,
  senderTypes: readonly string[] = VISITOR_VISIBLE_SENDER_TYPES,
) =>
  sql.raw(`(select m.${column} from message m
    where m.conversation_id = "conversation"."id"
      and m.sender_type in (${senderTypes.map((t) => `'${t}'`).join(", ")})
    order by m.created_at desc, m.id desc limit 1)`);

/**
 * When the customer's current wait for a teammate started: the latest move
 * into `waiting` (its `system` message), or the start of a child ticket,
 * which is created waiting. `last_message_at` moves with every message, so
 * it cannot say how long someone waits.
 */
const waitStartedAt = sql`coalesce((select w.created_at from ${message} w
    where w.conversation_id = ${conversation.id}
      and w.sender_type = 'system'
      and ${inArray(sql`w.content`, [...WAIT_START_SYSTEM_MESSAGES])}
    order by w.created_at desc, w.id desc limit 1), ${conversation.createdAt})`;

/** Since when the customer waits for a teammate; null when nobody waits. */
const waitingSince: SQL<Date | null> =
  sql`case when ${conversation.status} = 'waiting' then ${waitStartedAt} end`.mapWith(
    conversation.createdAt,
  );

const conversationSummarySelect = {
  id: conversation.id,
  agentId: conversation.agentId,
  agentName: agent.name,
  channel: conversation.channel,
  status: conversation.status,
  handlingMode: conversation.handlingMode,
  priority: conversation.priority,
  pinned: conversation.pinned,
  pinnedAt: conversation.pinnedAt,
  // Issue #611: the customer's and the workspace's rating of the conversation.
  csatRating: conversation.csatRating,
  ownerRating: conversation.ownerRating,
  unreadCount: conversation.unreadCount,
  title: conversation.title,
  escalationReason: conversation.escalationReason,
  lastMessageAt: conversation.lastMessageAt,
  createdAt: conversation.createdAt,
  waitingSince,
  cursorAt: sql<string>`(case when ${conversation.status} = 'waiting' then ${waitStartedAt} else ${conversation.lastMessageAt} end)::text`,
  contact: {
    id: contact.id,
    name: contact.name,
    email: contact.email,
    phone: contact.phone,
    // The website's verified user id (issue #514); null when anonymous.
    externalId: contact.externalId,
  },
  assignee: {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image,
  },
  team: { id: team.id, name: team.name },
  // Issue #518: child ticket, merge and workspace-defined status.
  parentConversationId: conversation.parentConversationId,
  mergedIntoId: conversation.mergedIntoId,
  customStatus: {
    id: customStatus.id,
    name: customStatus.name,
    color: customStatus.color,
  },
  lastMessageContent: sql<string | null>`${lastVisibleMessage("content")}`,
  lastMessageSenderType: sql<
    (typeof VISITOR_VISIBLE_SENDER_TYPES)[number] | null
  >`${lastVisibleMessage("sender_type")}`,
  /** The customer's own last words, which tell one guest from another. */
  lastCustomerMessage: sql<
    string | null
  >`${lastVisibleMessage("content", ["visitor"])}`,
};

function summaryQuery(workspaceId: string) {
  return db
    .select(conversationSummarySelect)
    .from(conversation)
    .innerJoin(
      agent,
      and(
        eq(agent.id, conversation.agentId),
        eq(agent.workspaceId, workspaceId),
      ),
    )
    .leftJoin(
      contact,
      and(
        eq(contact.id, conversation.contactId),
        eq(contact.workspaceId, workspaceId),
      ),
    )
    .leftJoin(user, eq(user.id, conversation.assignedUserId))
    .leftJoin(
      team,
      and(
        eq(team.id, conversation.teamId),
        eq(team.organizationId, workspaceId),
      ),
    )
    .leftJoin(
      customStatus,
      and(
        eq(customStatus.id, conversation.customStatusId),
        eq(customStatus.workspaceId, workspaceId),
      ),
    );
}

type SummaryRow = Awaited<ReturnType<typeof summaryQuery>>[number];

async function attachLabels(workspaceId: string, rows: SummaryRow[]) {
  const ids = rows.map((r) => r.id);
  const labelRows = ids.length
    ? await db
        .select({
          conversationId: conversationLabel.conversationId,
          id: label.id,
          name: label.name,
          color: label.color,
        })
        .from(conversationLabel)
        .innerJoin(
          label,
          and(
            eq(label.id, conversationLabel.labelId),
            eq(label.workspaceId, workspaceId),
          ),
        )
        .where(
          and(
            eq(conversationLabel.workspaceId, workspaceId),
            inArray(conversationLabel.conversationId, ids),
          ),
        )
        .orderBy(asc(label.name))
    : [];

  const byConversation = new Map<
    string,
    { id: string; name: string; color: string }[]
  >();
  for (const { conversationId, ...rest } of labelRows) {
    const list = byConversation.get(conversationId) ?? [];
    list.push(rest);
    byConversation.set(conversationId, list);
  }

  return rows.map(
    ({
      cursorAt: _cursorAt,
      lastMessageContent,
      lastMessageSenderType,
      ...row
    }) => ({
      ...row,
      lastMessage:
        lastMessageContent === null
          ? null
          : { content: lastMessageContent, senderType: lastMessageSenderType },
      labels: byConversation.get(row.id) ?? [],
    }),
  );
}

export type ConversationSummary = Awaited<
  ReturnType<typeof attachLabels>
>[number];

export interface ListConversationsInput {
  workspaceId: string;
  userId: string;
  /** `open` is every status except `closed`. */
  status?: ConversationRow["status"] | "open";
  handlingMode?: ConversationRow["handlingMode"];
  /** `me`, `unassigned`, or a user id. */
  assignee?: string;
  labelId?: string;
  teamId?: string;
  /** A workspace-defined status (issue #518). */
  customStatusId?: string;
  channel?: ConversationRow["channel"];
  agentId?: string;
  unreadOnly?: boolean;
  q?: string;
  cursor?: string;
  limit: number;
}

/**
 * How many of the workspace's latest chats a search reads in full, so it
 * never scans years of history. Older chats are still found by their contact,
 * title or last message.
 */
const SEARCHED_CHATS = 2_000;

/** Chats with the text in any message the customer could see. */
const saidIn = (workspaceId: string, pattern: string) =>
  inArray(
    conversation.id,
    sql`(select m.conversation_id from ${message} m
      where m.conversation_id = any(array(
          select recent.id from ${conversation} recent
          where recent.workspace_id = ${workspaceId}
          order by recent.last_message_at desc limit ${SEARCHED_CHATS}))
        and ${inArray(sql`m.sender_type`, [...VISITOR_VISIBLE_SENDER_TYPES])}
        and m.content ilike ${pattern})`,
  );

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * One page of the inbox: customers waiting for a teammate first, the longest
 * wait on top, then pinned conversations, then the latest activity (issue
 * #1058). Two ordered reads, not one sort over everything: the waiting set is
 * the small one, and the rest keeps its index order.
 */
export async function listConversations(input: ListConversationsInput) {
  const { workspaceId } = input;
  const cursor = input.cursor
    ? decodeConversationCursor(input.cursor)
    : undefined;
  const pattern = input.q ? `%${escapeLike(input.q)}%` : undefined;

  const conditions = [
    eq(conversation.workspaceId, workspaceId),
    // Playground threads are internal tests: only listed when asked for.
    input.channel
      ? eq(conversation.channel, input.channel)
      : ne(conversation.channel, "playground"),
    input.status === "open"
      ? ne(conversation.status, "closed")
      : input.status
        ? eq(conversation.status, input.status)
        : undefined,
    input.handlingMode
      ? eq(conversation.handlingMode, input.handlingMode)
      : undefined,
    input.agentId ? eq(conversation.agentId, input.agentId) : undefined,
    input.teamId ? eq(conversation.teamId, input.teamId) : undefined,
    input.customStatusId
      ? eq(conversation.customStatusId, input.customStatusId)
      : undefined,
    input.unreadOnly ? sql`${conversation.unreadCount} > 0` : undefined,
    input.assignee === "me"
      ? eq(conversation.assignedUserId, input.userId)
      : input.assignee === "unassigned"
        ? sql`${conversation.assignedUserId} is null`
        : input.assignee
          ? eq(conversation.assignedUserId, input.assignee)
          : undefined,
    input.labelId
      ? sql`exists (select 1 from ${conversationLabel}
          where ${conversationLabel.conversationId} = ${conversation.id}
            and ${conversationLabel.workspaceId} = ${workspaceId}
            and ${conversationLabel.labelId} = ${input.labelId})`
      : undefined,
    pattern
      ? or(
          sql`${contact.name} ilike ${pattern}`,
          sql`${contact.email} ilike ${pattern}`,
          sql`${contact.phone} ilike ${pattern}`,
          sql`${conversation.title} ilike ${pattern}`,
          sql`${lastVisibleMessage("content")} ilike ${pattern}`,
          saidIn(workspaceId, pattern),
        )
      : undefined,
  ];
  const wanted = input.limit + 1;

  const mayWait =
    !input.status || input.status === "open" || input.status === "waiting";
  const waiting =
    mayWait && (!cursor || cursor.waiting)
      ? await summaryQuery(workspaceId)
          .where(
            and(
              ...conditions,
              eq(conversation.status, "waiting"),
              cursor
                ? sql`(${waitStartedAt}, ${conversation.id}) > (${cursor.at}::timestamp, ${cursor.id})`
                : undefined,
            ),
          )
          .orderBy(asc(waitStartedAt), asc(conversation.id))
          .limit(wanted)
      : [];
  const others =
    input.status !== "waiting" && waiting.length < wanted
      ? await summaryQuery(workspaceId)
          .where(
            and(
              ...conditions,
              ne(conversation.status, "waiting"),
              cursor && !cursor.waiting
                ? sql`(${conversation.pinned}, ${conversation.lastMessageAt}, ${conversation.id}) < (${cursor.pinned}::boolean, ${cursor.at}::timestamp, ${cursor.id})`
                : undefined,
            ),
          )
          .orderBy(
            desc(conversation.pinned),
            desc(conversation.lastMessageAt),
            desc(conversation.id),
          )
          .limit(wanted - waiting.length)
      : [];
  // A conversation taken over between the two reads is in both: list it once.
  const waitingIds = new Set(waiting.map((row) => row.id));
  const rows = [...waiting, ...others.filter((row) => !waitingIds.has(row.id))];

  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  const nextCursor =
    waiting.length + others.length > input.limit && last
      ? encodeCursor({
          waiting: last.status === "waiting",
          pinned: last.pinned,
          at: last.cursorAt,
          id: last.id,
        })
      : null;

  return {
    conversations: await attachSla(
      workspaceId,
      await attachLabels(workspaceId, page),
    ),
    nextCursor,
  };
}

/**
 * The Closed view's count stops here (the UI shows "99+"), so it never scans
 * a workspace's whole closed history.
 */
export const CLOSED_COUNT_CAP = 100;

/**
 * Queue counts for the inbox views and the dashboard nav badge, in one
 * aggregate over the workspace's open conversations (the
 * `(workspace_id, status, ...)` index), with the same scope as the list:
 * `open` is every status except closed, playground threads are excluded.
 * `unread` counts open conversations with unread visitor messages.
 * `closed` feeds the Closed view chip from a separate query capped at
 * `CLOSED_COUNT_CAP` rows, so closed threads piling up never grow the cost.
 */
export async function getQueueCounts(workspaceId: string, userId: string) {
  const closedRows = db
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.status, "closed"),
        ne(conversation.channel, "playground"),
      ),
    )
    .limit(CLOSED_COUNT_CAP)
    .as("closed_rows");
  const [[row], [closedRow]] = await Promise.all([
    db
      .select({
        open: sql<number>`count(*)::int`,
        waiting: sql<number>`(count(*) filter (where ${conversation.status} = 'waiting'))::int`,
        mine: sql<number>`(count(*) filter (where ${conversation.assignedUserId} = ${userId}))::int`,
        unassigned: sql<number>`(count(*) filter (where ${conversation.assignedUserId} is null))::int`,
        unread: sql<number>`(count(*) filter (where ${conversation.unreadCount} > 0))::int`,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          ne(conversation.status, "closed"),
          ne(conversation.channel, "playground"),
        ),
      ),
    db.select({ closed: sql<number>`count(*)::int` }).from(closedRows),
  ]);
  return {
    open: row?.open ?? 0,
    waiting: row?.waiting ?? 0,
    mine: row?.mine ?? 0,
    unassigned: row?.unassigned ?? 0,
    unread: row?.unread ?? 0,
    closed: closedRow?.closed ?? 0,
  };
}

export type InboxQueueCounts = Awaited<ReturnType<typeof getQueueCounts>>;

/**
 * Larger threads are refused (checked with one aggregate before any message
 * body is loaded) rather than built in memory without bound.
 */
export const EXPORT_MAX_MESSAGES = 5000;
export const EXPORT_MAX_CONTENT_BYTES = 5 * 1024 * 1024;

export type ExportFormat = "json" | "csv";

/**
 * Exports one conversation's transcript for staff. Internal notes are left
 * out unless `includeNotes` is set, and then every row says whether it is an
 * internal note. Tenant-scoped like every inbox read, size-bounded and
 * audited (`conversation.export`).
 */
export async function exportConversation(
  actor: InboxActor,
  conversationId: string,
  options: { format: ExportFormat; includeNotes: boolean },
) {
  // One read-only snapshot, so the size check and the transcript agree.
  const data = await db.transaction(
    async (tx) => {
      const [head] = await tx
        .select({
          id: conversation.id,
          channel: conversation.channel,
          status: conversation.status,
          agentName: agent.name,
          title: conversation.title,
          createdAt: conversation.createdAt,
          contactId: contact.id,
          contactName: contact.name,
          contactEmail: contact.email,
          contactPhone: contact.phone,
        })
        .from(conversation)
        .innerJoin(
          agent,
          and(
            eq(agent.id, conversation.agentId),
            eq(agent.workspaceId, actor.workspaceId),
          ),
        )
        .leftJoin(
          contact,
          and(
            eq(contact.id, conversation.contactId),
            eq(contact.workspaceId, actor.workspaceId),
          ),
        )
        .where(
          and(
            eq(conversation.id, conversationId),
            eq(conversation.workspaceId, actor.workspaceId),
          ),
        )
        .limit(1);
      if (!head) throw notFound();

      // With the conversations merged into it (issue #518).
      const threadIds = await threadConversationIds(
        tx,
        actor.workspaceId,
        conversationId,
      );
      const scope = and(
        inArray(message.conversationId, threadIds),
        options.includeNotes ? undefined : ne(message.senderType, "note"),
      );
      const [size] = await tx
        .select({
          count: sql<number>`count(*)::int`,
          bytes:
            sql<number>`coalesce(sum(octet_length(${message.content})), 0)::bigint`.mapWith(
              Number,
            ),
        })
        .from(message)
        .where(scope);
      if (
        (size?.count ?? 0) > EXPORT_MAX_MESSAGES ||
        (size?.bytes ?? 0) > EXPORT_MAX_CONTENT_BYTES
      ) {
        throw new HttpException(HttpStatusCode.PAYLOAD_TOO_LARGE, {
          code: "inbox.export_too_large",
          message: `Only conversations up to ${EXPORT_MAX_MESSAGES} messages and ${EXPORT_MAX_CONTENT_BYTES / 1024 / 1024} MB of text can be exported`,
        });
      }

      const messages = await tx
        .select({
          id: message.id,
          createdAt: message.createdAt,
          senderType: message.senderType,
          content: message.content,
          deliveryStatus: message.deliveryStatus,
        })
        .from(message)
        .where(scope)
        .orderBy(asc(message.createdAt), asc(message.id));

      return {
        exportedAt: new Date(),
        includesInternalNotes: options.includeNotes,
        conversation: {
          id: head.id,
          channel: head.channel,
          status: head.status,
          agentName: head.agentName,
          title: head.title,
          createdAt: head.createdAt,
          contact: head.contactId
            ? {
                name: head.contactName,
                email: head.contactEmail,
                phone: head.contactPhone,
              }
            : null,
        },
        messages,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  await audit(actor, "conversation.export", conversationId, {
    format: options.format,
    includeNotes: options.includeNotes,
    messageCount: data.messages.length,
  });
  return {
    filename: `conversation-${conversationId}.${options.format}`,
    contentType:
      options.format === "csv"
        ? "text/csv; charset=utf-8"
        : "application/json; charset=utf-8",
    body: options.format === "csv" ? toExportCsv(data) : toExportJson(data),
  };
}

/**
 * One conversation for the thread view. WhatsApp threads also carry the 24h
 * window and opt-out state, so the composer can offer a template instead of
 * a free-form reply Meta would refuse; Messenger and Instagram threads carry
 * their 24h window (issue #107). `unreadAlertId` is the reader's own (#1061).
 */
export async function getConversation(
  { workspaceId, userId }: Pick<InboxActor, "workspaceId" | "userId">,
  conversationId: string,
) {
  const rows = await summaryQuery(workspaceId)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  const [summary] = await attachSla(
    workspaceId,
    await attachLabels(workspaceId, rows),
  );
  if (!summary) throw notFound();
  const [state, metaState, records, procedure, links, unreadAlertId] =
    await Promise.all([
      summary.channel === "whatsapp"
        ? getWhatsAppThreadState(db, workspaceId, conversationId)
        : null,
      isMetaChannel(summary.channel)
        ? getMetaThreadState(db, workspaceId, conversationId)
        : null,
      conversationRecords(workspaceId, conversationId),
      conversationProcedure(workspaceId, conversationId),
      ticketLinks(workspaceId, conversationId),
      unreadConversationAlertId(db, { workspaceId, conversationId, userId }),
    ]);
  return {
    ...summary,
    unreadAlertId,
    ...records,
    ...links,
    procedure,
    lastMessageUnanswered: await isLastMessageUnanswered(
      workspaceId,
      conversationId,
    ),
    whatsapp: state
      ? {
          connectionId: state.connectionId,
          windowOpen: state.windowOpen,
          windowClosesAt: state.windowClosesAt,
          optedOut: state.optedOut,
        }
      : null,
    meta: metaState
      ? {
          channelId: metaState.channelId,
          platform: metaState.platform,
          windowOpen: metaState.windowOpen,
          windowClosesAt: metaState.windowClosesAt,
        }
      : null,
  };
}

/**
 * The procedure the AI follows in this conversation (issue #476): name, step
 * and status as of the last AI reply, or null.
 */
async function conversationProcedure(
  workspaceId: string,
  conversationId: string,
) {
  const [row] = await db
    .select({ metadata: conversation.metadata })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  const procedure = row?.metadata?.procedure;
  if (!procedure) return null;
  return {
    id: procedure.procedureId,
    name: procedure.name,
    step: procedure.step,
    stepCount: procedure.stepCount,
    status: procedure.status,
    updatedAt: procedure.updatedAt,
  };
}

/**
 * The conversation's lead (latest) and open appointment requests, for the
 * contact panel; both lists stay tenant-scoped and use the conversation
 * indexes. Full records come from the leads/appointments APIs.
 */
async function conversationRecords(
  workspaceId: string,
  conversationId: string,
) {
  const [leadRows, appointmentRows] = await Promise.all([
    db
      .select({ id: lead.id, phone: lead.phone })
      .from(lead)
      .where(
        and(
          eq(lead.conversationId, conversationId),
          eq(lead.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(lead.createdAt), desc(lead.id))
      .limit(1),
    db
      .select({ id: appointmentRequest.id })
      .from(appointmentRequest)
      .where(
        and(
          eq(appointmentRequest.conversationId, conversationId),
          eq(appointmentRequest.workspaceId, workspaceId),
          inArray(appointmentRequest.status, [
            "requested",
            "confirmed",
            "rescheduled",
          ]),
        ),
      )
      .orderBy(desc(appointmentRequest.createdAt), desc(appointmentRequest.id)),
  ]);
  return {
    leadId: leadRows[0]?.id ?? null,
    // The phone the visitor typed (pre-chat form or chat). Kept on the lead,
    // never on the contact: it is unverified (see leads/service.ts).
    leadPhone: leadRows[0]?.phone ?? null,
    openAppointmentIds: appointmentRows.map((row) => row.id),
  };
}

function policyConflict(code: WhatsAppPolicyCode): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, {
    code: `whatsapp.${code}`,
    message: POLICY_MESSAGES[code],
  });
}

/**
 * Messenger and Instagram (issue #107): a free-form reply only inside Meta's
 * 24h window, so a closed one is a 409 before anything is stored.
 */
async function assertMetaWindowOpen(
  tx: AuditTx,
  workspaceId: string,
  conversationId: string,
): Promise<void> {
  const state = await getMetaThreadState(tx, workspaceId, conversationId);
  if (!state || state.windowOpen) return;
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "meta.outside_service_window",
    message:
      "Meta's 24-hour window has closed; the customer must message first",
  });
}

/**
 * `lock: "no key update"` serialises inbox writers but, unlike FOR UPDATE,
 * does not block the KEY SHARE lock a concurrent message insert needs for its
 * foreign key. Every writer takes the conversation row before the workspace
 * audit lock (the Chatwoot webhook included, issue #160), so they cannot
 * deadlock. `lock: "key share"` only keeps the row from being deleted until a
 * child row (note, label link) is written.
 */
async function assertConversation(
  executor: AuditTx | typeof db,
  workspaceId: string,
  conversationId: string,
  { lock }: { lock?: "no key update" | "key share" } = {},
) {
  const query = executor
    .select({
      id: conversation.id,
      status: conversation.status,
      handlingMode: conversation.handlingMode,
      channel: conversation.channel,
      assignedUserId: conversation.assignedUserId,
      teamId: conversation.teamId,
      pinned: conversation.pinned,
      priority: conversation.priority,
      ownerRating: conversation.ownerRating,
      unreadCount: conversation.unreadCount,
      parentConversationId: conversation.parentConversationId,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  const [row] = await (lock ? query.for(lock) : query);
  if (!row) throw notFound();
  return row;
}

/**
 * Staff thread read: newest page first, returned oldest-to-newest. The
 * thread includes the conversations merged into this one (issue #518). Each
 * message carries the viewer's translation (issue #516), or null.
 */
export async function listConversationMessages(input: {
  workspaceId: string;
  conversationId: string;
  /** The reading staff member: translations are in their language. */
  viewerId: string;
  cursor?: string;
  limit: number;
}) {
  await assertConversation(db, input.workspaceId, input.conversationId);
  const cursor = input.cursor ? decodeMessageCursor(input.cursor) : undefined;
  const threadIds = await threadConversationIds(
    db,
    input.workspaceId,
    input.conversationId,
  );

  const rows = await db
    .select({ row: message, cursorAt: sql<string>`${message.createdAt}::text` })
    .from(message)
    .where(
      and(
        inArray(message.conversationId, threadIds),
        cursor
          ? sql`(${message.createdAt}, ${message.id}) < (${cursor.at}::timestamp, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(input.limit + 1);

  const page = rows.slice(0, input.limit);
  const oldest = page.at(-1);
  const nextCursor =
    rows.length > input.limit && oldest
      ? encodeCursor({ at: oldest.cursorAt, id: oldest.row.id })
      : null;

  const rowsInOrder = page.map((r) => r.row).reverse();
  const [messages, translations] = await Promise.all([
    enrichThreadMessages(rowsInOrder, input.workspaceId),
    messageTranslationsFor({
      workspaceId: input.workspaceId,
      conversationIds: threadIds,
      userId: input.viewerId,
      messageIds: rowsInOrder.map((row) => row.id),
    }),
  ]);
  return {
    messages: messages.map((m) => ({
      ...m,
      translation: translations.get(m.id) ?? null,
    })),
    nextCursor,
  };
}

/**
 * Marks the conversation read through a message the agent has seen: unread
 * becomes the number of visitor messages created after it. Exact, so a
 * visitor message that arrived after the snapshot stays unread, and
 * idempotent (the count never goes up, repeating the call is a no-op).
 * Null when the thread had no message: every visitor message came after.
 */
export async function markConversationRead(
  actor: InboxActor,
  conversationId: string,
  throughMessageId: string | null,
) {
  await db.transaction(async (tx) => {
    const row = await assertConversation(
      tx,
      actor.workspaceId,
      conversationId,
      { lock: "no key update" },
    );
    // The thread the agent read, merged conversations included (#518).
    const threadIds = await threadConversationIds(
      tx,
      actor.workspaceId,
      conversationId,
    );
    let isUnseen: SQL | undefined;
    if (throughMessageId !== null) {
      const [through] = await tx
        .select({ createdAt: sql<string>`${message.createdAt}::text` })
        .from(message)
        .where(
          and(
            eq(message.id, throughMessageId),
            inArray(message.conversationId, threadIds),
          ),
        )
        .limit(1);
      if (!through) throw notFound("Message");
      isUnseen = sql`(${message.createdAt}, ${message.id}) > (${through.createdAt}::timestamp, ${throughMessageId})`;
    }

    const [after] = await tx
      .select({
        count: sql<number>`(count(*) filter (where ${message.senderType} = 'visitor'))::int`,
        // A handoff is a system message.
        events: sql<number>`(count(*) filter (where ${message.senderType} = 'system'))::int`,
      })
      .from(message)
      .where(
        and(
          inArray(message.conversationId, threadIds),
          inArray(message.senderType, ["visitor", "system"]),
          isUnseen,
        ),
      );
    // A newer customer message or handoff was not seen: an unread alert stands
    // for it too (a burst alerts once), so the alerts stay until it is.
    if (!after?.count && !after?.events) {
      await readConversationAlerts(tx, {
        workspaceId: actor.workspaceId,
        conversationId,
        userId: actor.userId,
      });
    }
    const unread = Math.min(row.unreadCount, after?.count ?? 0);
    if (unread === row.unreadCount) return;
    await tx
      .update(conversation)
      .set({ unreadCount: unread })
      .where(
        and(
          eq(conversation.id, conversationId),
          eq(conversation.workspaceId, actor.workspaceId),
        ),
      );
    await audit(
      actor,
      "conversation.read",
      conversationId,
      { unreadCount: { from: row.unreadCount, to: unread } },
      tx,
    );
  });
}

// ---------------------------------------------------------------------------
// Handling actions (state machine only)
// ---------------------------------------------------------------------------

/**
 * A Chatwoot Agent Bot conversation (#525) is answered from Chatwoot: a
 * staff reply here would never reach the customer, and only Chatwoot can
 * give the conversation to a person (it toggles it `open` there).
 */
function chatwootManaged(): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, {
    code: "conversation.chatwoot_managed",
    message:
      "This conversation is handled in Chatwoot: reply or take it over there",
  });
}
export type InboxHandoffEvent = Extract<
  HandoffEvent,
  "takeover" | "resume_ai" | "close" | "reopen"
>;

export async function applyHandoffAction(
  actor: InboxActor,
  conversationId: string,
  event: InboxHandoffEvent,
) {
  await saveHandoffAction(actor, conversationId, event);
  return getConversation(actor, conversationId);
}

/** The write behind `applyHandoffAction`, without the read back (bulk). */
export async function saveHandoffAction(
  actor: InboxActor,
  conversationId: string,
  event: InboxHandoffEvent,
) {
  if (event === "takeover") {
    // The channel never changes, so no lock is needed for this check.
    const row = await assertConversation(db, actor.workspaceId, conversationId);
    if (row.channel === "chatwoot") throw chatwootManaged();
  }
  await transitionConversation({
    workspaceId: actor.workspaceId,
    conversationId,
    event,
    actor: { type: "user", id: actor.userId },
    onlyFrom: INBOX_ONLY_FROM[event],
  });
}

// ---------------------------------------------------------------------------
// Metadata actions
// ---------------------------------------------------------------------------

export async function assignConversation(
  actor: InboxActor,
  conversationId: string,
  assigneeId: string | null,
) {
  await saveAssignment(actor, conversationId, assigneeId);
  return getConversation(actor, conversationId);
}

/** The write behind `assignConversation`, without the read back (bulk). */
export async function saveAssignment(
  actor: InboxActor,
  conversationId: string,
  assigneeId: string | null,
) {
  await db.transaction(async (tx) => {
    const row = await assertConversation(
      tx,
      actor.workspaceId,
      conversationId,
      { lock: "no key update" },
    );
    if (assigneeId) {
      await assertAssignableMember(tx, actor.workspaceId, assigneeId);
    }
    if (row.assignedUserId === assigneeId) return;
    await tx
      .update(conversation)
      .set({ assignedUserId: assigneeId })
      .where(
        and(
          eq(conversation.id, conversationId),
          eq(conversation.workspaceId, actor.workspaceId),
        ),
      );
    await audit(
      actor,
      assigneeId ? "conversation.assign" : "conversation.unassign",
      conversationId,
      { from: row.assignedUserId, to: assigneeId },
      tx,
    );
    if (assigneeId) {
      await alertAssignment(tx, {
        workspaceId: actor.workspaceId,
        conversationId,
        assigneeId,
        actorId: actor.userId,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Teams and automatic assignment (issue #478). Teams are Better Auth
// organization teams: created, renamed and staffed through its endpoints.
// ---------------------------------------------------------------------------

/**
 * Puts a conversation in a team's queue (or takes it out with null). One
 * waiting for or handled by a human without an assignee is auto-assigned in
 * the team.
 */
export async function setConversationTeam(
  actor: InboxActor,
  conversationId: string,
  teamId: string | null,
) {
  await saveConversationTeam(actor, conversationId, teamId);
  return getConversation(actor, conversationId);
}

/** The write behind `setConversationTeam`, without the read back (bulk). */
export async function saveConversationTeam(
  actor: InboxActor,
  conversationId: string,
  teamId: string | null,
) {
  await db.transaction(async (tx) => {
    const row = await assertConversation(
      tx,
      actor.workspaceId,
      conversationId,
      { lock: "no key update" },
    );
    if (teamId) await assertTeam(tx, actor.workspaceId, teamId);
    if (row.teamId !== teamId) {
      await tx
        .update(conversation)
        .set({ teamId })
        .where(
          and(
            eq(conversation.id, conversationId),
            eq(conversation.workspaceId, actor.workspaceId),
          ),
        );
      await audit(
        actor,
        "conversation.team",
        conversationId,
        { from: row.teamId, to: teamId },
        tx,
      );
    }
    if (teamId && !row.assignedUserId && ROUTABLE_STATUSES.has(row.status)) {
      const assigneeId = await autoAssignInTeam(tx, {
        workspaceId: actor.workspaceId,
        conversationId,
        teamId,
        actor: { type: "user", id: actor.userId },
      });
      if (assigneeId) {
        await alertAssignment(tx, {
          workspaceId: actor.workspaceId,
          conversationId,
          assigneeId,
          actorId: actor.userId,
        });
      }
    }
  });
}

/**
 * Teams (with their members), staff availability and load, and each agent's
 * default team: everything the inbox filter and the teams settings need.
 * Team members are listed only while they are members of this workspace.
 */
export async function getInboxTeams(workspaceId: string) {
  const [teams, memberships, staff, agents] = await Promise.all([
    db
      .select({ id: team.id, name: team.name })
      .from(team)
      .where(eq(team.organizationId, workspaceId))
      .orderBy(asc(team.name), asc(team.id)),
    db
      .select({ teamId: teamMember.teamId, userId: teamMember.userId })
      .from(teamMember)
      .innerJoin(
        team,
        and(
          eq(team.id, teamMember.teamId),
          eq(team.organizationId, workspaceId),
        ),
      )
      .innerJoin(
        member,
        and(
          eq(member.userId, teamMember.userId),
          eq(member.organizationId, workspaceId),
        ),
      )
      .orderBy(asc(teamMember.createdAt), asc(teamMember.id)),
    db
      .select({
        userId: member.userId,
        role: member.role,
        name: user.name,
        email: user.email,
        image: user.image,
        online: member.inboxOnline,
        maxOpenConversations: member.maxOpenConversations,
        openConversations: openConversationCount(workspaceId, member.userId),
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, workspaceId))
      .orderBy(asc(member.createdAt), asc(member.id)),
    db
      .select({
        id: agent.id,
        name: agent.name,
        defaultTeamId: agent.defaultTeamId,
      })
      .from(agent)
      .where(
        and(eq(agent.workspaceId, workspaceId), ne(agent.status, "archived")),
      )
      .orderBy(asc(agent.name), asc(agent.id)),
  ]);
  return {
    teams: teams.map((row) => ({
      ...row,
      memberIds: memberships
        .filter((m) => m.teamId === row.id)
        .map((m) => m.userId),
    })),
    staff,
    agents,
  };
}

function memberNotFound(): HttpException {
  return notFound("Member");
}

/** The signed-in member's own availability for auto-assignment. */
export async function setInboxAvailability(actor: InboxActor, online: boolean) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ online: member.inboxOnline })
      .from(member)
      .where(
        and(
          eq(member.organizationId, actor.workspaceId),
          eq(member.userId, actor.userId),
        ),
      )
      .limit(1)
      .for("no key update");
    if (!row) throw memberNotFound();
    if (row.online !== online) {
      await tx
        .update(member)
        .set({ inboxOnline: online })
        .where(
          and(
            eq(member.organizationId, actor.workspaceId),
            eq(member.userId, actor.userId),
          ),
        );
      await audit(
        actor,
        "member.availability",
        actor.userId,
        { from: row.online, to: online },
        tx,
      );
    }
    return { online };
  });
}

/** Admin: the most open conversations auto-assignment gives a member. */
export async function setMemberCapacity(
  actor: InboxActor,
  userId: string,
  maxOpenConversations: number | null,
) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ max: member.maxOpenConversations })
      .from(member)
      .where(
        and(
          eq(member.organizationId, actor.workspaceId),
          eq(member.userId, userId),
        ),
      )
      .limit(1)
      .for("no key update");
    if (!row) throw memberNotFound();
    if (row.max !== maxOpenConversations) {
      await tx
        .update(member)
        .set({ maxOpenConversations })
        .where(
          and(
            eq(member.organizationId, actor.workspaceId),
            eq(member.userId, userId),
          ),
        );
      await audit(
        actor,
        "member.capacity",
        userId,
        { from: row.max, to: maxOpenConversations },
        tx,
      );
    }
    return { userId, maxOpenConversations };
  });
}

/** Admin: the team an agent's AI handoffs are routed to (null: none). */
export async function setAgentDefaultTeam(
  actor: InboxActor,
  agentId: string,
  teamId: string | null,
) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ defaultTeamId: agent.defaultTeamId })
      .from(agent)
      .where(
        and(eq(agent.id, agentId), eq(agent.workspaceId, actor.workspaceId)),
      )
      .limit(1)
      .for("no key update");
    if (!row) throw notFound("Agent");
    if (teamId) await assertTeam(tx, actor.workspaceId, teamId);
    if (row.defaultTeamId !== teamId) {
      await tx
        .update(agent)
        .set({ defaultTeamId: teamId })
        .where(
          and(eq(agent.id, agentId), eq(agent.workspaceId, actor.workspaceId)),
        );
      await audit(
        actor,
        "agent.default_team",
        agentId,
        { from: row.defaultTeamId, to: teamId },
        tx,
      );
    }
    return { agentId, defaultTeamId: teamId };
  });
}

export async function updateConversationFlags(
  actor: InboxActor,
  conversationId: string,
  patch: {
    pinned?: boolean;
    priority?: ConversationRow["priority"];
    ownerRating?: "up" | "down" | null;
  },
) {
  await db.transaction(async (tx) => {
    const row = await assertConversation(
      tx,
      actor.workspaceId,
      conversationId,
      { lock: "no key update" },
    );
    const changes: Partial<typeof conversation.$inferInsert> = {};
    const diff: Record<string, unknown> = {};
    if (patch.pinned !== undefined && patch.pinned !== row.pinned) {
      changes.pinned = patch.pinned;
      changes.pinnedAt = patch.pinned ? new Date() : null;
      diff.pinned = { from: row.pinned, to: patch.pinned };
    }
    if (patch.priority !== undefined && patch.priority !== row.priority) {
      changes.priority = patch.priority;
      diff.priority = { from: row.priority, to: patch.priority };
    }
    if (
      patch.ownerRating !== undefined &&
      patch.ownerRating !== row.ownerRating
    ) {
      changes.ownerRating = patch.ownerRating;
      changes.ownerRatedAt = patch.ownerRating ? new Date() : null;
      changes.ownerRatedBy = patch.ownerRating ? actor.userId : null;
      diff.ownerRating = { from: row.ownerRating, to: patch.ownerRating };
    }
    if (Object.keys(changes).length === 0) return;
    await tx
      .update(conversation)
      .set(changes)
      .where(
        and(
          eq(conversation.id, conversationId),
          eq(conversation.workspaceId, actor.workspaceId),
        ),
      );
    await audit(actor, "conversation.update", conversationId, diff, tx);
  });
  return getConversation(actor, conversationId);
}

export async function addConversationLabel(
  actor: InboxActor,
  conversationId: string,
  labelId: string,
) {
  await saveLabelLink(actor, conversationId, labelId);
  return getConversation(actor, conversationId);
}

/** The write behind `addConversationLabel`, without the read back (bulk). */
export async function saveLabelLink(
  actor: InboxActor,
  conversationId: string,
  labelId: string,
) {
  await db.transaction(async (tx) => {
    await assertConversation(tx, actor.workspaceId, conversationId, {
      lock: "key share",
    });
    await assertLabel(tx, actor.workspaceId, labelId);
    const inserted = await tx
      .insert(conversationLabel)
      .values({ conversationId, labelId, workspaceId: actor.workspaceId })
      .onConflictDoNothing()
      .returning({ labelId: conversationLabel.labelId });
    if (inserted.length > 0) {
      await audit(
        actor,
        "conversation.label_add",
        conversationId,
        { labelId },
        tx,
      );
    }
  });
}

export async function removeConversationLabel(
  actor: InboxActor,
  conversationId: string,
  labelId: string,
) {
  await dropLabelLink(actor, conversationId, labelId);
  return getConversation(actor, conversationId);
}

/** The write behind `removeConversationLabel`, without the read back (bulk). */
export async function dropLabelLink(
  actor: InboxActor,
  conversationId: string,
  labelId: string,
) {
  await db.transaction(async (tx) => {
    await assertConversation(tx, actor.workspaceId, conversationId);
    await assertLabel(tx, actor.workspaceId, labelId);
    const removed = await tx
      .delete(conversationLabel)
      .where(
        and(
          eq(conversationLabel.workspaceId, actor.workspaceId),
          eq(conversationLabel.conversationId, conversationId),
          eq(conversationLabel.labelId, labelId),
        ),
      )
      .returning({ labelId: conversationLabel.labelId });
    if (removed.length > 0) {
      await audit(
        actor,
        "conversation.label_remove",
        conversationId,
        { labelId },
        tx,
      );
    }
  });
}

// ---------------------------------------------------------------------------
// Staff reply and internal note
// ---------------------------------------------------------------------------

/**
 * Staff write rule shared by replies and template sends. A child ticket
 * (issue #518) is internal work: the customer is answered on its parent.
 */
async function ensureStaffMayReply(
  tx: AuditTx,
  actor: InboxActor,
  row: {
    id: string;
    status: ConversationRow["status"];
    parentConversationId: string | null;
    channel: ConversationRow["channel"];
  },
) {
  assertReplyTarget(row);
  if (row.status === "waiting") {
    await transitionConversation(
      {
        workspaceId: actor.workspaceId,
        conversationId: row.id,
        event: "takeover",
        actor: { type: "user", id: actor.userId },
        reason: "staff_reply",
      },
      tx,
    );
  } else {
    assertStaffReplyStatus(row.status);
  }
}

/** Chatwoot answers its own conversations; a child ticket (#518) has none. */
function assertReplyTarget(row: {
  parentConversationId: string | null;
  channel: ConversationRow["channel"];
}) {
  if (row.channel === "chatwoot") throw chatwootManaged();
  if (row.parentConversationId) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "conversation.child_ticket",
      message: "Reply to the customer from the parent conversation",
    });
  }
}

function assertStaffReplyStatus(status: ConversationRow["status"]) {
  if (status === "waiting" || status === "human_handling") return;
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "conversation.not_human_handled",
    message: `Take over the conversation before replying (it is ${status})`,
  });
}

/** Images and buttons are Telegram extras: a 409 on any other channel. */
function assertTelegramExtrasAllowed(
  channel: ConversationRow["channel"],
  hasExtras: boolean,
) {
  if (!hasExtras || channel === "telegram") return;
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "message.telegram_only",
    message: "Images and buttons can only be sent on Telegram",
  });
}

export interface StaffReplyInput extends TelegramReplyExtras {
  content: string;
  draftId?: string;
}

const hashDraftParts = (parts: readonly unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url");

/**
 * The message primary key makes a draft unique without another table (#1283).
 * Scope it on the server so the caller cannot choose an existing message id.
 * The fingerprint covers what was typed before translation, salted with the
 * draft UUID. A retry can have a newer collision baseline.
 */
function staffDraft(
  actor: InboxActor,
  conversationId: string,
  kind: "human" | "note",
  input: StaffReplyInput,
  translate = false,
) {
  if (!input.draftId) return null;
  const id = hashDraftParts([
    actor.workspaceId,
    conversationId,
    actor.userId,
    kind,
    input.draftId,
  ]);
  const draftHash = hashDraftParts([
    input.draftId,
    input.content,
    input.imageUrl,
    input.buttons,
    translate,
  ]);

  return {
    id,
    metadata: { draftHash },
    // Check after assertConversation. Recheck under lock before inserting.
    async findSaved(executor: AuditTx | typeof db) {
      const [saved] = await executor
        .select()
        .from(message)
        .where(
          and(
            eq(message.id, id),
            eq(message.conversationId, conversationId),
            eq(message.senderRef, actor.userId),
            eq(message.senderType, kind),
          ),
        );
      if (saved && saved.metadata?.draftHash !== draftHash) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "message.draft_conflict",
          message: "This draft was already sent with different content",
        });
      }
      return saved;
    },
  };
}

/** A staff reply's collision check (issue #517) and translation (issue #516). */
export interface StaffReplyOptions extends ReplyCollisionCheck {
  /** Send the text in the customer's language; extras stay as typed. */
  translate?: boolean;
}

/**
 * Stores a staff reply. Allowed only while a human handles the conversation;
 * a `waiting` conversation is taken over by the replying staff member first
 * (same transaction). Anything else is a 409: the AI owns it, it is resolved,
 * an external provider owns the handoff, or Chatwoot answers it. An image
 * link and buttons are Telegram extras (409 elsewhere), kept in
 * `metadata.telegram` for the push. Someone else's reply after the message
 * the sender had seen is a 409 too until they confirm (issue #517). With
 * `translate` (issue #516) the customer gets the text in their language and
 * what was typed is kept too; the extras are sent as typed.
 */
export async function sendStaffReply(
  actor: InboxActor,
  conversationId: string,
  input: StaffReplyInput,
  options: StaffReplyOptions = {},
) {
  const { content, imageUrl, buttons } = input;
  const { translate, ...collision } = options;
  const draft = staffDraft(actor, conversationId, "human", input, translate);
  const extras: TelegramReplyExtras = {
    ...(imageUrl ? { imageUrl } : {}),
    ...(buttons && buttons.length > 0 ? { buttons } : {}),
  };
  const hasExtras = Object.keys(extras).length > 0;
  // The model call runs before the transaction: no row lock waits on it.
  // A reply refused anyway is refused before that billed call; the
  // transaction checks again under the row lock.
  let translated: TranslatedReply | null = null;
  if (translate) {
    const current = await assertConversation(
      db,
      actor.workspaceId,
      conversationId,
    );
    const saved = await draft?.findSaved(db);
    if (saved) return { saved, replayed: true };
    assertTelegramExtrasAllowed(current.channel, hasExtras);
    await assertNoReplyCollision(
      db,
      { workspaceId: actor.workspaceId, conversationId, userId: actor.userId },
      collision,
    );
    assertReplyTarget(current);
    assertStaffReplyStatus(current.status);
    // Only the text: a photo's caption keeps Telegram's caption limit.
    translated = await translateStaffReply(
      actor,
      conversationId,
      content,
      imageUrl ? { maxLength: MAX_TELEGRAM_CAPTION_CHARS } : {},
    );
  }
  return db.transaction(async (tx) => {
    const row = await assertConversation(
      tx,
      actor.workspaceId,
      conversationId,
      { lock: "no key update" },
    );
    // A concurrent request may have committed while we translated.
    const previous = await draft?.findSaved(tx);
    if (previous) return { saved: previous, replayed: true };
    assertTelegramExtrasAllowed(row.channel, hasExtras);
    await assertNoReplyCollision(
      tx,
      { workspaceId: actor.workspaceId, conversationId, userId: actor.userId },
      collision,
    );
    await ensureStaffMayReply(tx, actor, row);
    // Tell the caller before storing: outside the window only a template can
    // reach the customer (409, so the UI offers one).
    if (row.channel === "whatsapp") {
      const code = await checkWhatsAppSendPolicy(tx, {
        workspaceId: actor.workspaceId,
        conversationId,
        kind: "text",
      });
      if (code) throw policyConflict(code);
    }
    if (isMetaChannel(row.channel)) {
      await assertMetaWindowOpen(tx, actor.workspaceId, conversationId);
    }

    const email =
      row.channel === "email"
        ? await staffReplyEnvelope(tx, actor.workspaceId, conversationId)
        : null;
    const metadata = {
      ...draft?.metadata,
      ...(hasExtras ? { telegram: extras } : {}),
      ...(email ? { email } : {}),
    };
    const [saved] = await tx
      .insert(message)
      .values({
        id: draft?.id,
        conversationId,
        senderType: "human",
        senderRef: actor.userId,
        content: translated?.content ?? content,
        deliveryStatus: STORED_READ_CHANNELS.has(row.channel)
          ? "sent"
          : "pending",
        ...(draft || hasExtras || email ? { metadata } : {}),
        createdAt: sql`clock_timestamp()`,
      })
      .returning();
    if (!saved) throw new Error("Failed to store staff reply");
    if (translated) {
      await storeReplyOriginal(tx, {
        workspaceId: actor.workspaceId,
        conversationId,
        messageId: saved.id,
        original: translated.original,
      });
    }
    if (row.channel === "whatsapp") {
      const queued = await sendWhatsAppMessage(tx, {
        workspaceId: actor.workspaceId,
        messageId: saved.id,
      });
      // The window closed since the check above: refuse, store nothing.
      if (!queued.queued) throw policyConflict(queued.code);
    }
    await clearAnsweredAlerts(tx, {
      workspaceId: actor.workspaceId,
      conversationId,
      userId: actor.userId,
    });

    await tx
      .update(conversation)
      .set({ lastMessageAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(conversation.id, conversationId),
          eq(conversation.workspaceId, actor.workspaceId),
        ),
      );
    await audit(
      actor,
      "conversation.reply",
      conversationId,
      {
        messageId: saved.id,
        deliveryStatus: saved.deliveryStatus,
        ...(translated
          ? { translatedTo: translated.original.messageLanguage }
          : {}),
      },
      tx,
    );
    return { saved, replayed: false };
  });
}

/**
 * Pushes a just-stored or re-queued reply when its conversation is a
 * Telegram, Messenger, Instagram or email thread (after the transaction: the
 * send is a network call), and returns the message as it now stands. Other
 * channels: returned as is. Never throws: the reply is stored, and an error
 * would make staff send it again while the worker still sends this one.
 */
export async function pushChannelReply(
  actor: InboxActor,
  saved: MessageRow,
): Promise<MessageRow> {
  if (saved.deliveryStatus !== "pending") return saved;
  try {
    const pushed = await deliverPendingChannelReplies({
      workspaceId: actor.workspaceId,
      conversationId: saved.conversationId,
    });
    if (!pushed) return saved;
    const [fresh] = await db
      .select()
      .from(message)
      .where(eq(message.id, saved.id))
      .limit(1);
    return fresh ?? saved;
  } catch (error) {
    logger.error(
      {
        errorName: error instanceof Error ? error.name : "unknown",
        messageId: saved.id,
      },
      "Pushing a staff reply failed; the worker finishes it",
    );
    return saved;
  }
}

/**
 * Re-queues a failed WhatsApp, Telegram, Messenger, Instagram or email send
 * (agent or staff message): WhatsApp through its send entry point,
 * the others by `pushChannelReply` once committed (Meta's only inside its 24h
 * window; an appointment notice's email has its own retries). Only `failed`
 * outbound messages of such a conversation in the actor's workspace qualify;
 * audited. A send whose outcome the provider
 * never confirmed (`delivery_unconfirmed`) may have reached the customer, so
 * it is re-sent only when the caller accepts that duplicate risk.
 */
export async function retryMessageSend(
  actor: InboxActor,
  conversationId: string,
  messageId: string,
  options: { acceptDuplicateRisk?: boolean } = {},
) {
  return db.transaction(async (tx) => {
    const row = await assertConversation(
      tx,
      actor.workspaceId,
      conversationId,
      { lock: "key share" },
    );
    // Lock order shared with the outbox worker: send job, then message.
    await tx
      .select({ id: whatsappSendJob.id })
      .from(whatsappSendJob)
      .innerJoin(message, eq(message.id, whatsappSendJob.messageId))
      .where(
        and(
          eq(whatsappSendJob.messageId, messageId),
          eq(message.conversationId, conversationId),
        ),
      )
      .for("update", { of: whatsappSendJob });
    const [msg] = await tx
      .select({
        id: message.id,
        senderType: message.senderType,
        deliveryStatus: message.deliveryStatus,
        errorCode: sql<
          string | null
        >`${message.metadata} -> 'deliveryError' ->> 'code'`,
        hasEmail: sql<boolean>`coalesce(${message.metadata} ? 'email', false)`,
        isNotice: sql<boolean>`coalesce(${message.metadata} ? 'appointmentNotice', false)`,
      })
      .from(message)
      .where(
        and(
          eq(message.id, messageId),
          eq(message.conversationId, conversationId),
        ),
      )
      .limit(1)
      .for("update");
    if (!msg) throw notFound("Message");
    const isEmailReply =
      row.channel === "email" &&
      !msg.isNotice &&
      (msg.senderType === "human" ||
        (msg.senderType === "agent" && msg.hasEmail));
    if (
      (row.channel !== "whatsapp" &&
        row.channel !== "telegram" &&
        !isEmailReply &&
        !isMetaChannel(row.channel)) ||
      (msg.senderType !== "agent" && msg.senderType !== "human") ||
      msg.deliveryStatus !== "failed"
    ) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "message.not_retryable",
        message:
          "Only failed WhatsApp, Telegram, Messenger, Instagram or email replies can be re-sent",
      });
    }
    if (
      msg.errorCode === "delivery_unconfirmed" &&
      options.acceptDuplicateRisk !== true
    ) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "message.delivery_unconfirmed",
        message:
          "The provider never confirmed this message; it may already have been delivered. Retry with acceptDuplicateRisk to send it again.",
      });
    }
    if (isMetaChannel(row.channel)) {
      await assertMetaWindowOpen(tx, actor.workspaceId, conversationId);
    }

    // Stored without one before staff replies were emailed.
    const email =
      isEmailReply && !msg.hasEmail
        ? await staffReplyEnvelope(tx, actor.workspaceId, conversationId)
        : null;
    // Kept on the email: a later try that sends nothing does not undo it.
    const kept =
      isEmailReply && msg.hasEmail && msg.errorCode === "delivery_unconfirmed"
        ? sql`jsonb_set(${message.metadata}, '{email,mayHaveArrived}', 'true'::jsonb)`
        : sql`${message.metadata}`;
    const [updated] = await tx
      .update(message)
      .set({
        deliveryStatus: "pending",
        // An email keeps its Message-ID: the first send may have arrived.
        ...(isEmailReply ? {} : { providerMessageId: null }),
        metadata:
          row.channel === "telegram"
            ? resetTelegramDelivery()
            : isMetaChannel(row.channel)
              ? resetMetaDelivery()
              : email
                ? sql`(${message.metadata} - 'deliveryError') || ${JSON.stringify({ email })}::jsonb`
                : isEmailReply && msg.senderType === "agent"
                  ? // Whose reply it is now: the outbox sends it.
                    sql`jsonb_set(${kept} - 'deliveryError', '{email,approvedBy}', ${JSON.stringify(actor.userId)}::jsonb)`
                  : sql`${kept} - 'deliveryError'`,
      })
      .where(eq(message.id, messageId))
      .returning();
    if (!updated) throw notFound("Message");
    if (row.channel === "whatsapp") {
      const queued = await sendWhatsAppMessage(tx, {
        workspaceId: actor.workspaceId,
        messageId,
      });
      // Rolls back: the message keeps its earlier failure.
      if (!queued.queued) throw policyConflict(queued.code);
    }
    // Sent again by this person: their reply.
    await clearAnsweredAlerts(tx, {
      workspaceId: actor.workspaceId,
      conversationId,
      userId: actor.userId,
    });
    await audit(
      actor,
      "conversation.retry_send",
      conversationId,
      {
        messageId,
        previousError: msg.errorCode,
        acceptDuplicateRisk: options.acceptDuplicateRisk === true,
      },
      tx,
    );
    return updated;
  });
}

/**
 * Sends an approved template to re-open (or continue) a WhatsApp
 * conversation; templates are the only messages allowed outside the 24h
 * window. Same staff rule as a reply. The template must belong to the
 * thread's own connection; the stored message is the rendered text, the
 * template itself travels in `metadata.whatsappTemplate` to the outbox.
 * Checked for a reply collision like a reply (issue #517).
 */
export async function sendTemplateMessage(
  actor: InboxActor,
  conversationId: string,
  input: { templateId: string; parameters: string[] },
  collision: ReplyCollisionCheck = {},
) {
  return db.transaction(async (tx) => {
    const row = await assertConversation(
      tx,
      actor.workspaceId,
      conversationId,
      { lock: "no key update" },
    );
    await assertNoReplyCollision(
      tx,
      { workspaceId: actor.workspaceId, conversationId, userId: actor.userId },
      collision,
    );
    const state =
      row.channel === "whatsapp"
        ? await getWhatsAppThreadState(tx, actor.workspaceId, conversationId)
        : null;
    if (!state) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "whatsapp.not_whatsapp",
        message: "Templates can only be sent on WhatsApp conversations",
      });
    }
    const template = await findTemplate(
      tx,
      actor.workspaceId,
      state.connectionId,
      input.templateId,
    );
    if (template.status !== "approved") {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "whatsapp.template_not_approved",
        message: "Only approved templates can be sent",
      });
    }
    if (input.parameters.length !== template.variableCount) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "whatsapp.template_parameters",
        message: `This template needs ${template.variableCount} values`,
      });
    }
    if (state.optedOut) throw policyConflict("contact_opted_out");
    await ensureStaffMayReply(tx, actor, row);

    const [saved] = await tx
      .insert(message)
      .values({
        conversationId,
        senderType: "human",
        senderRef: actor.userId,
        content: renderTemplateBody(template.bodyText, input.parameters),
        deliveryStatus: "pending",
        metadata: {
          whatsappTemplate: {
            templateId: template.id,
            name: template.name,
            languageCode: template.languageCode,
            category: template.category,
            parameters: input.parameters,
          },
        },
        createdAt: sql`clock_timestamp()`,
      })
      .returning();
    if (!saved) throw new Error("Failed to store template message");
    const queued = await sendWhatsAppMessage(tx, {
      workspaceId: actor.workspaceId,
      messageId: saved.id,
    });
    if (!queued.queued) throw policyConflict(queued.code);
    await clearAnsweredAlerts(tx, {
      workspaceId: actor.workspaceId,
      conversationId,
      userId: actor.userId,
    });

    await tx
      .update(conversation)
      .set({ lastMessageAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(conversation.id, conversationId),
          eq(conversation.workspaceId, actor.workspaceId),
        ),
      );
    await audit(
      actor,
      "conversation.template_send",
      conversationId,
      {
        messageId: saved.id,
        templateId: template.id,
        name: template.name,
        languageCode: template.languageCode,
      },
      tx,
    );
    return saved;
  });
}

/** Internal note: never shown to the visitor or sent to the model. */
export async function addInternalNote(
  actor: InboxActor,
  conversationId: string,
  content: string,
  draftId?: string,
) {
  const draft = staffDraft(actor, conversationId, "note", { content, draftId });
  return db.transaction(async (tx) => {
    await assertConversation(tx, actor.workspaceId, conversationId, {
      lock: draft ? "no key update" : "key share",
    });
    const previous = await draft?.findSaved(tx);
    if (previous) return previous;
    const [saved] = await tx
      .insert(message)
      .values({
        id: draft?.id,
        metadata: draft?.metadata,
        conversationId,
        senderType: "note",
        senderRef: actor.userId,
        content,
        createdAt: sql`clock_timestamp()`,
      })
      .returning();
    if (!saved) throw new Error("Failed to store note");
    await audit(
      actor,
      "conversation.note",
      conversationId,
      { messageId: saved.id },
      tx,
    );
    return saved;
  });
}

// ---------------------------------------------------------------------------
// Labels (workspace-scoped, unique name per workspace)
// ---------------------------------------------------------------------------

function labelConflict(): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, {
    code: "label.name_conflict",
    message: "A label with this name already exists in this workspace",
  });
}

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause?.code === "23505";
}

export function listLabels(workspaceId: string) {
  return db
    .select({ id: label.id, name: label.name, color: label.color })
    .from(label)
    .where(eq(label.workspaceId, workspaceId))
    .orderBy(asc(label.name));
}

export function createLabel(
  actor: InboxActor,
  input: { name: string; color?: string },
) {
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(label)
      .values({ workspaceId: actor.workspaceId, ...input })
      .onConflictDoNothing()
      .returning({ id: label.id, name: label.name, color: label.color });
    if (!created) throw labelConflict();
    await audit(actor, "label.create", created.id, input, tx);
    return created;
  });
}

export async function updateLabel(
  actor: InboxActor,
  labelId: string,
  patch: { name?: string; color?: string },
) {
  try {
    return await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(label)
        .set(patch)
        .where(
          and(eq(label.id, labelId), eq(label.workspaceId, actor.workspaceId)),
        )
        .returning({ id: label.id, name: label.name, color: label.color });
      if (!updated) throw notFound("Label");
      await audit(actor, "label.update", labelId, patch, tx);
      return updated;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw labelConflict();
    throw error;
  }
}

export function deleteLabel(actor: InboxActor, labelId: string) {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(label)
      .where(
        and(eq(label.id, labelId), eq(label.workspaceId, actor.workspaceId)),
      )
      .returning({ id: label.id, name: label.name });
    if (!deleted) throw notFound("Label");
    await removeRuleLabel(tx, actor.workspaceId, labelId);
    await audit(actor, "label.delete", labelId, { name: deleted.name }, tx);
  });
}

/**
 * Issue #477: the agents' triage rules stop adding a deleted label (a rule
 * left with nothing to do goes), so their analysis settings, which accept
 * only existing labels, still save.
 */
async function removeRuleLabel(
  tx: AuditTx,
  workspaceId: string,
  labelId: string,
) {
  const agents = await tx
    .select({ id: agent.id, analysisSettings: agent.analysisSettings })
    .from(agent)
    .where(
      and(
        eq(agent.workspaceId, workspaceId),
        sql`jsonb_path_exists(${agent.analysisSettings}, '$.rules[*].labelIds[*] ? (@ == $id)', jsonb_build_object('id', ${labelId}::text))`,
      ),
    )
    .for("update");
  for (const row of agents) {
    const next = row.analysisSettings
      ? withoutRuleLabel(row.analysisSettings, labelId)
      : null;
    if (!next) continue;
    await tx
      .update(agent)
      .set({ analysisSettings: next })
      .where(and(eq(agent.id, row.id), eq(agent.workspaceId, workspaceId)));
  }
}

// ---------------------------------------------------------------------------
// Canned responses (workspace-scoped, unique title per workspace)
// ---------------------------------------------------------------------------

const cannedColumns = {
  id: cannedResponse.id,
  title: cannedResponse.title,
  body: cannedResponse.body,
  updatedAt: cannedResponse.updatedAt,
};

/** Titles are unique per workspace (`canned_response_workspace_title_idx`). */
function cannedTitleConflict(): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, {
    code: "canned_response.title_conflict",
    message: "A canned response with this title already exists",
  });
}

export function listCannedResponses(workspaceId: string) {
  return db
    .select(cannedColumns)
    .from(cannedResponse)
    .where(eq(cannedResponse.workspaceId, workspaceId))
    .orderBy(asc(cannedResponse.title));
}

export function createCannedResponse(
  actor: InboxActor,
  input: { title: string; body: string },
) {
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(cannedResponse)
      .values({ workspaceId: actor.workspaceId, ...input })
      .onConflictDoNothing()
      .returning(cannedColumns);
    if (!created) throw cannedTitleConflict();
    await audit(
      actor,
      "canned_response.create",
      created.id,
      { title: input.title },
      tx,
    );
    return created;
  });
}

export async function updateCannedResponse(
  actor: InboxActor,
  cannedResponseId: string,
  patch: { title?: string; body?: string },
) {
  try {
    return await updateCannedResponseRow(actor, cannedResponseId, patch);
  } catch (error) {
    if (isUniqueViolation(error)) throw cannedTitleConflict();
    throw error;
  }
}

function updateCannedResponseRow(
  actor: InboxActor,
  cannedResponseId: string,
  patch: { title?: string; body?: string },
) {
  return db.transaction(async (tx) => {
    // A foreign or missing id matches no row: 404, never a title clash.
    const [updated] = await tx
      .update(cannedResponse)
      .set(patch)
      .where(
        and(
          eq(cannedResponse.id, cannedResponseId),
          eq(cannedResponse.workspaceId, actor.workspaceId),
        ),
      )
      .returning(cannedColumns);
    if (!updated) throw notFound("Canned response");
    await audit(
      actor,
      "canned_response.update",
      cannedResponseId,
      { title: patch.title ?? null, bodyChanged: patch.body !== undefined },
      tx,
    );
    return updated;
  });
}

export function deleteCannedResponse(
  actor: InboxActor,
  cannedResponseId: string,
) {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(cannedResponse)
      .where(
        and(
          eq(cannedResponse.id, cannedResponseId),
          eq(cannedResponse.workspaceId, actor.workspaceId),
        ),
      )
      .returning({ id: cannedResponse.id, title: cannedResponse.title });
    if (!deleted) throw notFound("Canned response");
    await audit(
      actor,
      "canned_response.delete",
      cannedResponseId,
      { title: deleted.title },
      tx,
    );
  });
}

// ---------------------------------------------------------------------------
// Notifications. Read state is per user (`notification_read`, issue #160); a
// row with the legacy workspace-wide `read_at` stays read for everyone.
// ---------------------------------------------------------------------------

export function listNotifications(input: {
  workspaceId: string;
  userId: string;
  unreadOnly?: boolean;
  limit: number;
}) {
  return db
    .select({
      id: notification.id,
      type: notification.type,
      title: notification.title,
      body: notification.body,
      resourceRef: notification.resourceRef,
      readAt:
        sql<Date | null>`coalesce(${notificationRead.readAt}, ${notification.readAt})`.mapWith(
          notification.readAt,
        ),
      createdAt: notification.createdAt,
    })
    .from(notification)
    .leftJoin(
      notificationRead,
      and(
        eq(notificationRead.notificationId, notification.id),
        eq(notificationRead.workspaceId, input.workspaceId),
        eq(notificationRead.userId, input.userId),
      ),
    )
    .where(
      and(
        eq(notification.workspaceId, input.workspaceId),
        visibleAlerts(input.userId),
        input.unreadOnly
          ? and(
              isNull(notification.readAt),
              isNull(notificationRead.notificationId),
            )
          : undefined,
      ),
    )
    .orderBy(desc(notification.createdAt), desc(notification.id))
    .limit(input.limit);
}

/**
 * Marks one notification (or, without an id, every unread one) read for the
 * acting user only; teammates keep their own unread state.
 */
export function markNotificationsRead(
  actor: InboxActor,
  notificationId?: string,
) {
  return db.transaction(async (tx) => {
    if (notificationId) {
      const [exists] = await tx
        .select({ id: notification.id })
        .from(notification)
        .where(
          and(
            eq(notification.workspaceId, actor.workspaceId),
            eq(notification.id, notificationId),
            visibleAlerts(actor.userId),
          ),
        )
        .limit(1);
      if (!exists) throw notFound("Notification");
    }
    const updated = await tx.execute<{ id: string }>(sql`
      insert into ${notificationRead} ("notification_id", "user_id", "workspace_id")
      select ${notification.id}, ${actor.userId}, ${actor.workspaceId}
      from ${notification}
      where ${notification.workspaceId} = ${actor.workspaceId}
        and ${notification.readAt} is null
        and ${visibleAlerts(actor.userId)}
        ${notificationId ? sql`and ${notification.id} = ${notificationId}` : sql``}
      on conflict do nothing
      returning "notification_id" as id`);
    const ids = [...updated].map((r) => r.id);
    if (ids.length > 0) {
      await audit(
        actor,
        "notification.read",
        notificationId ?? "*",
        { ids },
        tx,
      );
    }
    return { updated: ids.length };
  });
}
