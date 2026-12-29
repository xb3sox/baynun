/**
 * Rule and macro actions (issue #479). Each action runs in its own savepoint
 * of the caller's transaction (which holds the conversation row), so an
 * action that cannot apply (a deleted team, a closed WhatsApp window) is
 * recorded as skipped without undoing the others. Every change is audited:
 * as `system` with the rule id for rules, as the staff member with the macro
 * id for macros.
 */
import { and, eq, sql } from "@workspace/db";
import {
  cannedResponse,
  conversation,
  conversationLabel,
  message,
} from "@workspace/db/schema";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { staffReplyEnvelope } from "../channels/email/outbound";
import { deliverPendingChannelReplies } from "../channels/push";
import { transitionConversation } from "../escalation/handoff";
import {
  checkWhatsAppSendPolicy,
  sendWhatsAppMessage,
} from "../whatsapp/outbox";
import { alertAssignment, readConversationAlerts } from "./alerts";
import { autoAssignInTeam } from "./assignment";
import {
  assertAssignableMember,
  assertLabel,
  assertTeam,
  INBOX_ONLY_FROM,
  ROUTABLE_STATUSES,
  STORED_READ_CHANNELS,
} from "./guards";

import type { AuditTx } from "../audit/service";
import type { HandoffActor } from "../escalation/handoff";
import type {
  AutomationAction,
  AutomationActionResult,
} from "@workspace/db/schema";

/** Who runs the actions: a rule (the worker) or a staff member's macro. */
export type AutomationSource =
  | { kind: "rule"; ruleId: string }
  | {
      kind: "macro";
      macroId: string;
      userId: string;
      ipAddress?: string | null;
      userAgent?: string | null;
    };

export interface ActionContext {
  tx: AuditTx;
  workspaceId: string;
  conversationId: string;
  source: AutomationSource;
}

type Outcome = "applied" | "unchanged";

/** An action that cannot apply here: recorded as skipped with this code. */
function skip(code: string, message = "Automation action skipped") {
  return new HttpException(HttpStatusCode.CONFLICT, { code, message });
}

function handoffActor(source: AutomationSource): HandoffActor {
  return source.kind === "rule"
    ? { type: "system" }
    : { type: "user", id: source.userId };
}

function sourceRef(source: AutomationSource) {
  return source.kind === "rule"
    ? { ruleId: source.ruleId }
    : { macroId: source.macroId };
}

function audit(
  ctx: ActionContext,
  verb: string,
  diff: Record<string, unknown>,
) {
  const { source } = ctx;
  return recordAuditEvent(
    {
      workspaceId: ctx.workspaceId,
      actorType: source.kind === "rule" ? "system" : "user",
      actorId: source.kind === "rule" ? null : source.userId,
      action: `conversation.${verb}`,
      resourceType: "conversation",
      resourceId: ctx.conversationId,
      ipAddress: source.kind === "macro" ? (source.ipAddress ?? null) : null,
      userAgent: source.kind === "macro" ? (source.userAgent ?? null) : null,
      diff: { ...diff, automation: sourceRef(source) },
    },
    ctx.tx,
  );
}

/** The conversation as the previous actions left it (the caller locked it). */
async function current(ctx: ActionContext) {
  const [row] = await ctx.tx
    .select({
      status: conversation.status,
      channel: conversation.channel,
      parentConversationId: conversation.parentConversationId,
      priority: conversation.priority,
      assignedUserId: conversation.assignedUserId,
      teamId: conversation.teamId,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, ctx.conversationId),
        eq(conversation.workspaceId, ctx.workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw skip("automation.conversation_not_found");
  return row;
}

function setConversation(
  ctx: ActionContext,
  values: Partial<typeof conversation.$inferInsert>,
) {
  return ctx.tx
    .update(conversation)
    .set(values)
    .where(
      and(
        eq(conversation.id, ctx.conversationId),
        eq(conversation.workspaceId, ctx.workspaceId),
      ),
    );
}

/** A missing (deleted, or another workspace's) row: a specific skip code. */
async function requireRow(check: () => Promise<void>, code: string) {
  try {
    await check();
  } catch (error) {
    if (error instanceof HttpException) throw skip(code);
    throw error;
  }
}

function alertAssignee(ctx: ActionContext, assigneeId: string) {
  return alertAssignment(ctx.tx, {
    workspaceId: ctx.workspaceId,
    conversationId: ctx.conversationId,
    assigneeId,
    actorId: ctx.source.kind === "macro" ? ctx.source.userId : null,
  });
}

async function assignUser(
  ctx: ActionContext,
  userId: string,
): Promise<Outcome> {
  await assertAssignableMember(ctx.tx, ctx.workspaceId, userId);
  const row = await current(ctx);
  if (row.assignedUserId === userId) return "unchanged";
  await setConversation(ctx, { assignedUserId: userId });
  await audit(ctx, "assign", { from: row.assignedUserId, to: userId });
  await alertAssignee(ctx, userId);
  return "applied";
}

async function assignTeam(
  ctx: ActionContext,
  teamId: string,
): Promise<Outcome> {
  await requireRow(
    () => assertTeam(ctx.tx, ctx.workspaceId, teamId),
    "automation.team_not_found",
  );
  const row = await current(ctx);
  let outcome: Outcome = "unchanged";
  if (row.teamId !== teamId) {
    await setConversation(ctx, { teamId });
    await audit(ctx, "team", { from: row.teamId, to: teamId });
    outcome = "applied";
  }
  // Same rule as a staff team change (issue #478): a conversation waiting
  // for or handled by a human without an assignee is routed in the team.
  if (!row.assignedUserId && ROUTABLE_STATUSES.has(row.status)) {
    const assignee = await autoAssignInTeam(ctx.tx, {
      workspaceId: ctx.workspaceId,
      conversationId: ctx.conversationId,
      teamId,
      actor:
        ctx.source.kind === "rule"
          ? { type: "system" }
          : { type: "user", id: ctx.source.userId },
    });
    if (assignee) {
      await alertAssignee(ctx, assignee);
      outcome = "applied";
    }
  }
  return outcome;
}

async function addLabel(ctx: ActionContext, labelId: string): Promise<Outcome> {
  await requireRow(
    () => assertLabel(ctx.tx, ctx.workspaceId, labelId),
    "automation.label_not_found",
  );
  const inserted = await ctx.tx
    .insert(conversationLabel)
    .values({
      conversationId: ctx.conversationId,
      labelId,
      workspaceId: ctx.workspaceId,
    })
    .onConflictDoNothing()
    .returning({ labelId: conversationLabel.labelId });
  if (inserted.length === 0) return "unchanged";
  await audit(ctx, "label_add", { labelId });
  return "applied";
}

async function setPriority(
  ctx: ActionContext,
  priority: Extract<AutomationAction, { type: "set_priority" }>["priority"],
): Promise<Outcome> {
  const row = await current(ctx);
  if (row.priority === priority) return "unchanged";
  await setConversation(ctx, { priority });
  await audit(ctx, "update", {
    priority: { from: row.priority, to: priority },
  });
  return "applied";
}

/**
 * Channels a canned reply can reach: stored reads, WhatsApp's outbox, and
 * Telegram, Messenger and Instagram (stored `pending`, pushed once the
 * caller commits: #567, #612). Email only takes a macro's, the staff
 * member's own reply: a rule's would be an automatic email outside the
 * inbox's reply mode and caps (#459).
 */
function canReply(
  channel: (typeof conversation.$inferSelect)["channel"],
  isMacro: boolean,
) {
  return (
    (channel === "email" && isMacro) ||
    STORED_READ_CHANNELS.has(channel) ||
    channel === "whatsapp" ||
    channel === "telegram" ||
    channel === "messenger" ||
    channel === "instagram"
  );
}

/**
 * After the actions' transaction commits: pushes a canned reply stored
 * `pending` for a Telegram chat, a Messenger / Instagram DM or an email
 * thread (a network call, so never inside it). A failed or missed push (a
 * crash after commit) leaves the reply pending for the worker's outbox sweeps
 * (#568, #107); never throws.
 */
export async function pushAppliedReplies(
  workspaceId: string,
  conversationId: string,
  results: AutomationActionResult[],
): Promise<void> {
  const replied = results.some(
    (r) => r.type === "send_canned_reply" && r.outcome === "applied",
  );
  if (!replied) return;
  try {
    await deliverPendingChannelReplies({ workspaceId, conversationId });
  } catch (error) {
    // Error name only: no content or tokens.
    logger.warn(
      { errorName: error instanceof Error ? error.name : "unknown" },
      "Automation reply push failed",
    );
  }
}

/**
 * A rule's reply is an automated agent message; a macro's is the staff
 * member's own reply, so it follows the staff reply rule (a `waiting`
 * conversation is taken over first, an AI-handled one is refused). Never on
 * a child ticket (#518). WhatsApp
 * free-form text only goes out inside the 24-hour service window.
 */
async function sendCannedReply(
  ctx: ActionContext,
  cannedResponseId: string,
): Promise<Outcome> {
  const [canned] = await ctx.tx
    .select({ body: cannedResponse.body })
    .from(cannedResponse)
    .where(
      and(
        eq(cannedResponse.id, cannedResponseId),
        eq(cannedResponse.workspaceId, ctx.workspaceId),
      ),
    )
    .limit(1);
  if (!canned) throw skip("automation.canned_response_not_found");

  const row = await current(ctx);
  if (!canReply(row.channel, ctx.source.kind === "macro"))
    throw skip("automation.channel_unsupported");
  // A child ticket (#518) is internal: the customer is answered on its parent.
  if (row.parentConversationId) throw skip("conversation.child_ticket");
  const { source } = ctx;
  if (source.kind === "macro") {
    if (row.status === "waiting") {
      await transitionConversation(
        {
          workspaceId: ctx.workspaceId,
          conversationId: ctx.conversationId,
          event: "takeover",
          actor: { type: "user", id: source.userId },
          reason: "macro",
        },
        ctx.tx,
      );
    } else if (row.status !== "human_handling") {
      throw skip("conversation.not_human_handled");
    }
  }
  if (row.channel === "whatsapp") {
    const code = await checkWhatsAppSendPolicy(ctx.tx, {
      workspaceId: ctx.workspaceId,
      conversationId: ctx.conversationId,
      kind: "text",
    });
    if (code) throw skip(`whatsapp.${code}`);
  }

  const email =
    row.channel === "email"
      ? await staffReplyEnvelope(ctx.tx, ctx.workspaceId, ctx.conversationId)
      : null;
  const [saved] = await ctx.tx
    .insert(message)
    .values({
      conversationId: ctx.conversationId,
      senderType: source.kind === "macro" ? "human" : "agent",
      senderRef: source.kind === "macro" ? source.userId : null,
      content: canned.body,
      deliveryStatus: STORED_READ_CHANNELS.has(row.channel)
        ? "sent"
        : "pending",
      metadata: {
        automation: { ...sourceRef(source), cannedResponseId },
        ...(email ? { email } : {}),
      },
      createdAt: sql`clock_timestamp()`,
    })
    .returning({ id: message.id, deliveryStatus: message.deliveryStatus });
  if (!saved) throw new Error("Failed to store the canned reply");
  if (row.channel === "whatsapp") {
    const queued = await sendWhatsAppMessage(ctx.tx, {
      workspaceId: ctx.workspaceId,
      messageId: saved.id,
    });
    // The window closed since the check: the savepoint drops the message.
    if (!queued.queued) throw skip(`whatsapp.${queued.code}`);
  }
  if (source.kind === "macro") {
    await readConversationAlerts(ctx.tx, {
      workspaceId: ctx.workspaceId,
      conversationId: ctx.conversationId,
      userId: source.userId,
    });
  }
  await ctx.tx
    .update(conversation)
    .set({ lastMessageAt: sql`clock_timestamp()` })
    .where(
      and(
        eq(conversation.id, ctx.conversationId),
        eq(conversation.workspaceId, ctx.workspaceId),
      ),
    );
  await audit(ctx, "reply", {
    messageId: saved.id,
    cannedResponseId,
    deliveryStatus: saved.deliveryStatus,
  });
  return "applied";
}

/** Resolves like the inbox does: never a provider-owned (`escalated`) one. */
async function resolve(ctx: ActionContext): Promise<Outcome> {
  const row = await current(ctx);
  if (row.status === "closed") return "unchanged";
  await transitionConversation(
    {
      workspaceId: ctx.workspaceId,
      conversationId: ctx.conversationId,
      event: "close",
      actor: handoffActor(ctx.source),
      reason: "automation",
      onlyFrom: INBOX_ONLY_FROM.close,
    },
    ctx.tx,
  );
  return "applied";
}

/** Hands an AI-handled conversation to a human (and its team queue). */
async function handoff(ctx: ActionContext): Promise<Outcome> {
  const row = await current(ctx);
  if (row.status === "waiting" || row.status === "human_handling") {
    return "unchanged";
  }
  await transitionConversation(
    {
      workspaceId: ctx.workspaceId,
      conversationId: ctx.conversationId,
      event: "escalate",
      actor: handoffActor(ctx.source),
      reason: "automation",
      onlyFrom: ["active"],
    },
    ctx.tx,
  );
  return "applied";
}

function runAction(
  ctx: ActionContext,
  action: AutomationAction,
): Promise<Outcome> {
  switch (action.type) {
    case "assign_user":
      return assignUser(ctx, action.userId);
    case "assign_team":
      return assignTeam(ctx, action.teamId);
    case "add_label":
      return addLabel(ctx, action.labelId);
    case "set_priority":
      return setPriority(ctx, action.priority);
    case "send_canned_reply":
      return sendCannedReply(ctx, action.cannedResponseId);
    case "resolve":
      return resolve(ctx);
    case "handoff":
      return handoff(ctx);
  }
}

/**
 * Runs the actions in order, each in a savepoint. An action that cannot
 * apply is skipped with its error code; an unexpected error is logged (type
 * only, no data) and recorded as failed. The next actions still run.
 */
export async function runActions(
  ctx: ActionContext,
  actions: readonly AutomationAction[],
): Promise<AutomationActionResult[]> {
  const results: AutomationActionResult[] = [];
  for (const action of actions) {
    try {
      const outcome = await ctx.tx.transaction((tx) =>
        runAction({ ...ctx, tx }, action),
      );
      results.push({ type: action.type, outcome });
    } catch (error) {
      // This includes `audit.workspace_erasing` (#742): an action (an
      // `assign_team`) that audits while its workspace is being erased is
      // recorded as skipped and not retried. That is fine: the workspace
      // and this run go with the erase.
      if (error instanceof HttpException) {
        results.push({
          type: action.type,
          outcome: "skipped",
          code: error.code ?? "automation.skipped",
        });
        continue;
      }
      logger.error(
        {
          action: action.type,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "Automation action failed",
      );
      results.push({
        type: action.type,
        outcome: "failed",
        code: "automation.action_failed",
      });
    }
  }
  return results;
}

/** One status for a run: every action held, some did not, or none did. */
export function runStatus(
  results: readonly AutomationActionResult[],
): "succeeded" | "partial" | "failed" {
  const held = results.filter(
    (r) => r.outcome === "applied" || r.outcome === "unchanged",
  ).length;
  if (held === results.length) return "succeeded";
  return held > 0 ? "partial" : "failed";
}
