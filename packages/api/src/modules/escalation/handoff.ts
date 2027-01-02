/**
 * Conversation handoff state machine (issue #54).
 *
 * The single owner of who answers a conversation. Every handling change goes
 * through `transitionConversation`, which locks the conversation row
 * (`SELECT ... FOR UPDATE`), checks the allowed-transition table, flips
 * `status` + `handling_mode`, and writes a `system` message plus an audit
 * entry in the same transaction. No in-memory locks: the Postgres row lock
 * serialises transitions, visitor-message ingest and AI-reply persistence
 * across every API instance.
 *
 * States (conversation.status):
 * - `active`          AI answers (handling_mode = ai)
 * - `waiting`         built-in handoff requested, no staff yet (AI paused)
 * - `human_handling`  a staff member took over (AI paused); back to `waiting`
 *                     when that person leaves the workspace
 * - `escalated`       an external provider (Chatwoot) owns the handoff (AI paused)
 * - `closed`          resolved; the next visitor message reopens it in AI mode
 *                     (a merged conversation reopens `waiting` instead: staff
 *                     merged it, so it never goes back to the AI on its own)
 *
 * In-flight race (decision: discard). An AI turn is bound to the visitor
 * message that started it; it stays valid only while the AI owns the
 * conversation AND no transition happened since that message (every
 * transition writes a `system` message, which acts as the revision marker,
 * so takeover -> resume during one stream still invalidates it).
 * - AI-authored rows are written only through `withAiTurnGuard`, which checks
 *   validity under the row lock: a reply finishing after a takeover is never
 *   stored (no history, inbox, transcript or widget-reload exposure).
 * - `watchAiTurn` polls validity while the model streams and aborts the
 *   generation once it is lost, so the visitor stops receiving tokens within
 *   one poll interval of the takeover committing.
 * - A visitor message gets at most one reply: a turn is also lost once a
 *   reply naming it (`metadata.replyTo`) is stored, so a retry racing the
 *   original generation never stores a second answer.
 */
import { and, desc, eq, inArray, sql } from "@workspace/db";
import { conversation, dbClockUtc, message } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { isDemoWorkspace } from "../demo/config";
import {
  alertCustomerReply,
  alertHandoff,
  readConversationAlerts,
} from "../inbox/alerts";
import { routeHandoff } from "../inbox/assignment";
import { endSlaCycle, startSlaCycle } from "../inbox/sla";
import { lockChatAfterContact } from "../privacy/contact-links";
import {
  enqueueWebhookEvent,
  isWebhookSilentChannel,
} from "../webhooks/outbox";
import { STAFF_REOPEN_MESSAGE, SYSTEM_MESSAGES } from "./system-messages";

import type { AuditTx } from "../audit/service";

export type ConversationStatus = (typeof conversation.$inferSelect)["status"];
export type HandlingMode = (typeof conversation.$inferSelect)["handlingMode"];

export const HANDOFF_TRANSITIONS = {
  /** Built-in handoff: visitor, model or rule asked for a human. */
  escalate: { from: ["active"], to: "waiting" },
  /** External provider (Chatwoot) owns the handoff. */
  external_escalate: { from: ["active"], to: "escalated" },
  /** A staff member takes the conversation (exactly one can win). */
  takeover: { from: ["active", "waiting"], to: "human_handling" },
  /** Who handled it left the workspace: it waits for a person again. */
  release: { from: ["human_handling"], to: "waiting" },
  /** Staff (or the external provider) hands the conversation back to the AI. */
  resume_ai: { from: ["waiting", "human_handling", "escalated"], to: "active" },
  close: {
    from: ["active", "waiting", "human_handling", "escalated"],
    to: "closed",
  },
  /** A new visitor message on a resolved conversation. */
  reopen: { from: ["closed"], to: "active" },
  /** The same on a conversation merged into another (#518): staff answer it. */
  reopen_merged: { from: ["closed"], to: "waiting" },
} as const satisfies Record<
  string,
  { from: readonly ConversationStatus[]; to: ConversationStatus }
>;

/** A handoff nobody answers for this long is emailed to the team (#1050). */
export const HANDOFF_EMAIL_DELAY_MS = 5 * 60_000;

export type HandoffEvent = keyof typeof HANDOFF_TRANSITIONS;

export { REOPEN_SYSTEM_MESSAGES, SYSTEM_MESSAGES } from "./system-messages";

export function handlingModeFor(status: ConversationStatus): HandlingMode {
  return status === "active" || status === "closed" ? "ai" : "human";
}

/** The one definition of "the AI may answer this conversation". */
export function aiMayAnswer(row: {
  status: ConversationStatus;
  handlingMode: HandlingMode;
}): boolean {
  return row.status === "active" && row.handlingMode === "ai";
}

export function canTransition(
  from: ConversationStatus,
  event: HandoffEvent,
): boolean {
  return (HANDOFF_TRANSITIONS[event].from as readonly string[]).includes(from);
}

export class HandoffTransitionError extends HttpException {
  constructor(
    readonly event: HandoffEvent,
    readonly from: ConversationStatus,
  ) {
    super(HttpStatusCode.CONFLICT, {
      code: "conversation.invalid_transition",
      message: `Cannot ${event} a conversation that is ${from}`,
    });
  }
}

export interface HandoffActor {
  type: "user" | "system" | "webhook";
  id?: string | null;
}

export interface TransitionInput {
  workspaceId: string;
  conversationId: string;
  event: HandoffEvent;
  actor: HandoffActor;
  reason?: string;
  /** Narrows the table: the move must start from one of these states. */
  onlyFrom?: readonly ConversationStatus[];
  /** Extra conversation columns written with the transition. */
  patch?: Partial<
    Pick<typeof conversation.$inferInsert, "escalatedTo" | "leadCaptured">
  >;
}

function notFound(): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: "Conversation not found",
  });
}

async function lockConversation(
  tx: AuditTx,
  workspaceId: string,
  conversationId: string,
) {
  const [row] = await tx
    .select({
      status: conversation.status,
      handlingMode: conversation.handlingMode,
      mergedIntoId: conversation.mergedIntoId,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1)
    .for("update");
  return row;
}

async function applyLockedTransition(
  tx: AuditTx,
  input: TransitionInput,
  from: ConversationStatus,
): Promise<{ from: ConversationStatus; to: ConversationStatus }> {
  if (
    !canTransition(from, input.event) ||
    (input.onlyFrom && !input.onlyFrom.includes(from))
  ) {
    throw new HandoffTransitionError(input.event, from);
  }
  const to: ConversationStatus = HANDOFF_TRANSITIONS[input.event].to;
  const isEscalation =
    input.event === "escalate" || input.event === "external_escalate";

  const [updated] = await tx
    .update(conversation)
    .set({
      ...input.patch,
      status: to,
      handlingMode: handlingModeFor(to),
      lastMessageAt: sql`clock_timestamp()`,
      ...(input.event === "takeover"
        ? { assignedUserId: input.actor.id ?? null }
        : {}),
      ...(isEscalation ? { escalationReason: input.reason ?? null } : {}),
    })
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .returning({
      agentId: conversation.agentId,
      channel: conversation.channel,
    });

  // Built-in handoff: staff answer it from this app's inbox.
  const isBuiltinHandoff =
    input.event === "escalate" ||
    input.event === "release" ||
    input.event === "reopen_merged";
  const isTest =
    updated?.channel === "playground" || isDemoWorkspace(input.workspaceId);

  await tx.insert(message).values({
    conversationId: input.conversationId,
    senderType: "system",
    senderRef: input.actor.type === "user" ? (input.actor.id ?? null) : null,
    content:
      input.event === "reopen" && input.actor.type === "user"
        ? STAFF_REOPEN_MESSAGE
        : SYSTEM_MESSAGES[input.event],
    createdAt: sql`clock_timestamp()`,
    // When the "customer is waiting" email is due (`waiting-email.ts`).
    ...(isBuiltinHandoff && !isTest
      ? {
          nextAttemptAt: sql`${dbClockUtc()} + make_interval(secs => ${HANDOFF_EMAIL_DELAY_MS / 1000})`,
        }
      : {}),
  });

  await recordAuditEvent(
    {
      workspaceId: input.workspaceId,
      actorType: input.actor.type,
      actorId: input.actor.id ?? null,
      action: `conversation.${input.event}`,
      resourceType: "conversation",
      resourceId: input.conversationId,
      diff: { from, to, reason: input.reason ?? null },
    },
    tx,
  );

  // Outbox events commit (or roll back) with the transition itself.
  const webhookType = webhookEventFor(from, to);
  if (webhookType && updated && !isWebhookSilentChannel(updated.channel)) {
    await enqueueWebhookEvent(tx, {
      workspaceId: input.workspaceId,
      type: webhookType,
      data: {
        conversationId: input.conversationId,
        agentId: updated.agentId,
        channel: updated.channel,
        from,
        to,
        reason:
          webhookType === "conversation.handed_off"
            ? (input.reason ?? null)
            : null,
      },
    });
  }

  // Issue #478: route to the agent's default team.
  if (isBuiltinHandoff) {
    await routeHandoff(tx, {
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
    });
    // Once routed, so the teammate it went to is the one alerted (#1061).
    await alertHandoff(tx, {
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      reason: input.reason,
    });
  }
  // Whoever takes it over has seen what its alerts were about.
  if (input.event === "takeover" && input.actor.id) {
    await readConversationAlerts(tx, {
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      userId: input.actor.id,
    });
  }

  // Inbox SLAs (issue #521): a stay in the human queue is one SLA cycle.
  const cycle = {
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
  };
  if (handlingModeFor(to) === "human") await startSlaCycle(tx, cycle);
  else await endSlaCycle(tx, cycle);

  return { from, to };
}

/**
 * The webhook a transition emits: AI → human is a handoff (staff taking
 * over a waiting conversation is not a second one); any close resolves.
 */
export function webhookEventFor(
  from: ConversationStatus,
  to: ConversationStatus,
): "conversation.handed_off" | "conversation.resolved" | null {
  if (to === "closed") return "conversation.resolved";
  if (from === "active" && handlingModeFor(to) === "human") {
    return "conversation.handed_off";
  }
  return null;
}

/**
 * Applies one handoff transition atomically. Throws `HandoffTransitionError`
 * (409) for a transition the table does not allow and 404 when the
 * conversation is not in `workspaceId`.
 */
export async function transitionConversation(
  input: TransitionInput,
  tx?: AuditTx,
): Promise<{ from: ConversationStatus; to: ConversationStatus }> {
  const run = async (executor: AuditTx) => {
    const row = await lockConversation(
      executor,
      input.workspaceId,
      input.conversationId,
    );
    if (!row) throw notFound();
    return applyLockedTransition(executor, input, row.status);
  };
  return tx ? run(tx) : db.transaction(run);
}

/**
 * Hands an AI conversation to the people who answer its channel, with one
 * alert here: the inbox, or for Chatwoot (#525) its agents, for whom the
 * bridge opens the conversation there after the turn.
 */
export async function handOffToStaff(
  tx: AuditTx,
  input: {
    workspaceId: string;
    conversationId: string;
    channel: string;
    reason: string;
  },
): Promise<void> {
  const { workspaceId, conversationId, reason } = input;
  const isChatwoot = input.channel === "chatwoot";
  await transitionConversation(
    {
      workspaceId,
      conversationId,
      event: isChatwoot ? "external_escalate" : "escalate",
      actor: { type: "system" },
      reason,
    },
    tx,
  );
  // The built-in handoff alerts by itself.
  if (isChatwoot) {
    await alertHandoff(tx, { workspaceId, conversationId, reason });
  }
}

/**
 * Stores a visitor message and decides — under the conversation row lock —
 * whether the AI answers it. A closed conversation is reopened in AI mode,
 * a merged one (#518) `waiting` for staff. Every inbound message bumps
 * `unread_count` and `last_message_at`; on a merged conversation also the
 * target's `unread_count`, since the target's thread shows the message.
 */
export async function recordVisitorMessage(input: {
  workspaceId: string;
  conversationId: string;
  content: string;
  /** Channel provider message id (unique: a replayed delivery fails here). */
  providerMessageId?: string;
  metadata?: Record<string, unknown>;
  /**
   * Called under the lock when the AI will answer; throwing rejects the
   * message atomically (nothing stored). Used for the AI spend cap, which
   * must not block a message a human is waiting for.
   */
  beforeAiTurn?: () => void;
}): Promise<{
  messageId: string;
  status: ConversationStatus;
  aiAnswers: boolean;
}> {
  return db.transaction(async (tx) => {
    // A merge target is locked before the conversations merged into it, as
    // a merge does (it re-points them after locking their target).
    const [peek] = await tx
      .select({ mergedIntoId: conversation.mergedIntoId })
      .from(conversation)
      .where(
        and(
          eq(conversation.id, input.conversationId),
          eq(conversation.workspaceId, input.workspaceId),
        ),
      )
      .limit(1);
    const mergedInto = peek?.mergedIntoId ?? null;
    const target = mergedInto
      ? await lockConversation(tx, input.workspaceId, mergedInto)
      : undefined;
    const row = await lockConversation(
      tx,
      input.workspaceId,
      input.conversationId,
    );
    if (!row) throw notFound();

    let state: Pick<typeof row, "status" | "handlingMode"> = row;
    if (row.status === "closed") {
      const { to } = await applyLockedTransition(
        tx,
        {
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          event: row.mergedIntoId ? "reopen_merged" : "reopen",
          actor: { type: "system" },
        },
        row.status,
      );
      state = { status: to, handlingMode: handlingModeFor(to) };
    }
    if (aiMayAnswer(state)) input.beforeAiTurn?.();

    const [saved] = await tx
      .insert(message)
      .values({
        conversationId: input.conversationId,
        senderType: "visitor",
        content: input.content,
        providerMessageId: input.providerMessageId,
        metadata: input.metadata,
        createdAt: sql`clock_timestamp()`,
      })
      .returning({ id: message.id });
    if (!saved) throw new Error("Failed to store visitor message");

    await tx
      .update(conversation)
      .set({
        unreadCount: sql`${conversation.unreadCount} + 1`,
        lastMessageAt: sql`clock_timestamp()`,
      })
      .where(eq(conversation.id, input.conversationId));
    // The target's thread shows this message too: it counts it unread
    // (unless the conversation was re-pointed meanwhile, to a target that
    // is not locked here).
    const thread = row.mergedIntoId === mergedInto ? target : undefined;
    if (mergedInto && thread) {
      await tx
        .update(conversation)
        .set({ unreadCount: sql`${conversation.unreadCount} + 1` })
        .where(
          and(
            eq(conversation.id, mergedInto),
            eq(conversation.workspaceId, input.workspaceId),
          ),
        );
    }

    // Also while it waits: staff may have read, or answered, the handoff alert.
    // A merged conversation can wait while its target does not.
    const isOnPerson = [state.status, thread?.status].some(
      (status) => status === "waiting" || status === "human_handling",
    );
    if (isOnPerson) {
      await alertCustomerReply(tx, {
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
      });
    }

    return {
      messageId: saved.id,
      status: state.status,
      aiAnswers: aiMayAnswer(state),
    };
  });
}

/** One AI turn: the visitor message the AI is answering. */
export interface AiTurn {
  workspaceId: string;
  conversationId: string;
  visitorMessageId: string;
  /**
   * The message the turn started after (default: the visitor message). Only
   * transitions after it end the turn; a retry starts after the latest one.
   */
  startedAfterMessageId?: string;
}

async function isTurnValid(
  executor: AuditTx | typeof db,
  turn: AiTurn,
  row: { status: ConversationStatus; handlingMode: HandlingMode } | undefined,
): Promise<boolean> {
  if (!row || !aiMayAnswer(row)) return false;
  const startedAfter = turn.startedAfterMessageId ?? turn.visitorMessageId;
  const [transitioned] = await executor
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        eq(message.conversationId, turn.conversationId),
        eq(message.senderType, "system"),
        sql`${message.createdAt} > (select m.created_at from message m where m.id = ${startedAfter})`,
      ),
    )
    .limit(1);
  if (transitioned) return false;
  const [answered] = await executor
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        eq(message.conversationId, turn.conversationId),
        inArray(message.senderType, ["agent", "human"]),
        sql`${message.metadata}->>'replyTo' = ${turn.visitorMessageId}`,
      ),
    )
    .limit(1);
  return !answered;
}

/**
 * Starts a retry turn for an already-stored visitor message under the row
 * lock: a closed conversation reopens as for a new message (in AI mode, or
 * `waiting` for staff when merged). The turn starts after the latest
 * transition, so earlier ones do not end it.
 * Only the latest turn can be retried: a visitor, agent or staff message
 * stored after it makes the retry stale (409 `chat.retry_stale`), so an old
 * question is never answered out of order or after staff handled it.
 */
export async function beginVisitorRetryTurn(input: {
  workspaceId: string;
  conversationId: string;
  visitorMessageId: string;
}): Promise<{
  status: ConversationStatus;
  aiAnswers: boolean;
  startedAfterMessageId?: string;
}> {
  return db.transaction(async (tx) => {
    const row = await lockConversation(
      tx,
      input.workspaceId,
      input.conversationId,
    );
    if (!row) throw notFound();

    const [later] = await tx
      .select({ id: message.id })
      .from(message)
      .where(
        and(
          eq(message.conversationId, input.conversationId),
          inArray(message.senderType, ["visitor", "agent", "human"]),
          sql`${message.createdAt} > (select m.created_at from message m where m.id = ${input.visitorMessageId})`,
        ),
      )
      .limit(1);
    if (later) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "chat.retry_stale",
        message: "Only the latest unanswered message can be retried",
      });
    }

    let state: Pick<typeof row, "status" | "handlingMode"> = row;
    if (row.status === "closed") {
      const { to } = await applyLockedTransition(
        tx,
        {
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          event: row.mergedIntoId ? "reopen_merged" : "reopen",
          actor: { type: "system" },
        },
        row.status,
      );
      state = { status: to, handlingMode: handlingModeFor(to) };
    }
    if (!aiMayAnswer(state)) return { status: state.status, aiAnswers: false };

    const [latest] = await tx
      .select({ id: message.id })
      .from(message)
      .where(
        and(
          eq(message.conversationId, input.conversationId),
          eq(message.senderType, "system"),
        ),
      )
      .orderBy(desc(message.createdAt), desc(message.id))
      .limit(1);
    return {
      status: state.status,
      aiAnswers: true,
      startedAfterMessageId: latest?.id,
    };
  });
}

/** Non-locking check: lets the pipeline skip AI work for a lost turn. */
export async function isAiTurnCurrent(turn: AiTurn): Promise<boolean> {
  const [row] = await db
    .select({
      status: conversation.status,
      handlingMode: conversation.handlingMode,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, turn.conversationId),
        eq(conversation.workspaceId, turn.workspaceId),
      ),
    )
    .limit(1);
  return isTurnValid(db, turn, row);
}

/**
 * Runs `write` (an AI-authored message insert) only if the turn is still
 * valid, holding the row lock so a concurrent transition either commits
 * first (write discarded, returns null) or waits until the write committed.
 */
export async function withAiTurnGuard<T>(
  turn: AiTurn,
  write: (tx: AuditTx) => Promise<T>,
): Promise<T | null> {
  return db.transaction(async (tx) => {
    // The write may save details on the chat's contact.
    await lockChatAfterContact(tx, turn);
    const row = await lockConversation(
      tx,
      turn.workspaceId,
      turn.conversationId,
    );
    if (!(await isTurnValid(tx, turn, row))) return null;
    return write(tx);
  });
}

/**
 * A stored channel message the agent cannot answer goes to staff (#1061),
 * once: a redelivery, a later message or a turn someone already took is a
 * no-op.
 */
export async function handOffUnanswered(input: {
  workspaceId: string;
  conversationId: string;
  channel: string;
  recorded: { messageId: string; aiAnswers: boolean };
  reason: string;
}): Promise<void> {
  if (!input.recorded.aiAnswers) return;
  await withAiTurnGuard(
    {
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      visitorMessageId: input.recorded.messageId,
    },
    (tx) => handOffToStaff(tx, input),
  );
}

/** Why a message to a draft, paused or archived agent went to staff. */
export const AGENT_NOT_LIVE_REASON = "agent_not_live";

/**
 * Polls turn validity while a model stream is open and calls `onLost` once
 * (e.g. to abort the generation) after a transition took the turn away.
 * Returns a stop function; it also stops itself after `maxMs`.
 */
export function watchAiTurn(
  turn: AiTurn,
  onLost: () => void,
  { intervalMs = 250, maxMs = 600_000 } = {},
): () => void {
  let stopped = false;
  let busy = false;
  const poll = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      const valid = await isAiTurnCurrent(turn);
      if (!valid && !stopped) {
        stop();
        onLost();
      }
    } catch {
      // Transient read failure: try again on the next tick.
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void poll(), intervalMs);
  const deadline = setTimeout(() => stop(), maxMs);
  timer.unref?.();
  deadline.unref?.();
  function stop() {
    stopped = true;
    clearInterval(timer);
    clearTimeout(deadline);
  }
  return stop;
}
