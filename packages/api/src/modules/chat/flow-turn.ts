import { and, eq, ne, sql } from "@workspace/db";
import {
  contact,
  conversation,
  message,
  notification,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { transitionConversation, withAiTurnGuard } from "../escalation/handoff";
import { upsertConversationLead } from "../leads/service";
import { flowActionSucceeded, runFlowAction } from "./action-tools";
import { runFlowTurn } from "./flows";

import type { AuditTx } from "../audit/service";
import type { AiTurn } from "../escalation/handoff";
import type { ChatActionCall, ChatActionTool } from "./action-tools";
import type { FlowTurnResult } from "./flows";
import type {
  AgentFlow,
  AgentFlowButton,
  ConversationFlowState,
} from "@workspace/db/schema";

/** Flow variables that fill the conversation's lead (issue #494). */
const LEAD_VARIABLES = ["name", "email", "phone"] as const;

/**
 * Channels that show a flow's quick replies and bring the next message back
 * to its run. The Public API starts a new conversation on every call and
 * email has no buttons: the AI answers there.
 */
const FLOW_CHANNELS: ReadonlySet<string> = new Set([
  "playground",
  "widget",
  "hosted",
  "whatsapp",
]);

/** Stored on a flow reply as `message.metadata.flow`. */
export interface FlowReplyMetadata {
  id: string;
  nodeId: string;
  status: ConversationFlowState["status"];
  /** Quick replies: widget and hosted page buttons, WhatsApp interactive. */
  buttons?: AgentFlowButton[];
}

export interface FlowTurnContext {
  aiTurn: AiTurn;
  agentId: string;
  channel: string;
  flows: readonly AgentFlow[];
  stored: ConversationFlowState | null;
  /** The visitor's message. */
  text: string;
  /** The turn's tools: only these run from an HTTP node. */
  tools: readonly ChatActionTool[];
  replyMetadata: { replyTo: string };
  deliveryStatus: "pending" | "sent";
  startedAt: number;
  /** Queues a stored reply for its channel sender (WhatsApp). */
  queueReply: (tx: AuditTx, messageId: string | undefined) => Promise<void>;
  /** The localized "a teammate will reply" notice. */
  handoffNotice: () => Promise<string>;
}

export type FlowTurnDecision =
  /** No flow reply: the AI answers (a flow may have handed back). */
  | { kind: "ai" }
  /** A takeover or another answer took the turn. */
  | { kind: "lost" }
  /** The flow answered; the reply is stored (and queued). */
  | { kind: "reply"; text: string; escalated: boolean };

/**
 * Runs the agent's flows for one visitor message (issue #494) and stores
 * what they did: the reply (quick replies in its metadata), the
 * conversation's flow state, answers saved to the lead, a handoff. Before
 * the AI, like an order lookup: a flow reply means no model call.
 */
export async function executeFlowTurn(
  ctx: FlowTurnContext,
): Promise<FlowTurnDecision> {
  if (!FLOW_CHANNELS.has(ctx.channel)) return { kind: "ai" };
  const { workspaceId, conversationId, visitorMessageId } = ctx.aiTurn;
  const enabled = ctx.flows.some((flow) => flow.enabled);
  if (!enabled && ctx.stored?.status !== "waiting") return { kind: "ai" };

  const calls: ChatActionCall[] = [];
  const result = await runFlowTurn({
    flows: ctx.flows,
    stored: ctx.stored,
    text: ctx.text,
    isConversationStart: await isConversationStart(ctx),
    runAction: async ({ toolId, variables }) => {
      const { body, ...call } = await runFlowAction({
        tools: ctx.tools,
        workspaceId,
        agentId: ctx.agentId,
        conversationId,
        toolId,
        variables,
      });
      calls.push(call);
      return { ok: flowActionSucceeded(call), body };
    },
  });

  if (!result.changed) return { kind: "ai" };
  const text = await replyText(ctx, result);
  if (text === null) {
    // State only (handed back, finished silently, a stale state dropped):
    // the AI answers. Lost only if the conversation moved on meanwhile.
    const saved = await withAiTurnGuard(ctx.aiTurn, async (tx) => {
      await storeFlowState(tx, ctx, result);
      return true;
    });
    return saved === null ? { kind: "lost" } : { kind: "ai" };
  }

  // Handed back with something to say first: that part is its own message
  // (not the answer to this turn, which the AI still writes).
  const answers = result.outcome !== "ai";
  const metadata: Record<string, unknown> = {
    ...(answers ? ctx.replyMetadata : {}),
    flow: {
      id: result.state?.flowId ?? result.flowId ?? "",
      nodeId: result.state?.nodeId ?? "",
      status: result.state?.status ?? "completed",
      ...(result.buttons.length > 0 ? { buttons: result.buttons } : {}),
    } satisfies FlowReplyMetadata,
    ...(calls.length > 0 ? { toolCalls: calls } : {}),
  };
  const stored = await withAiTurnGuard(ctx.aiTurn, async (tx) => {
    const [saved] = await tx
      .insert(message)
      .values({
        conversationId,
        senderType: "agent",
        metadata,
        deliveryStatus: ctx.deliveryStatus,
        content: text,
        latencyMs: Date.now() - ctx.startedAt,
      })
      .returning({ id: message.id });
    await ctx.queueReply(tx, saved?.id);
    await storeFlowState(tx, ctx, result);
    let escalated = false;
    if (result.outcome === "handoff" && ctx.channel !== "playground") {
      escalated = await handOff(tx, ctx, result.flowId ?? "");
    }
    return { escalated };
  });
  if (stored === null) return { kind: "lost" };
  if (!answers) return { kind: "ai" };
  logger.debug(
    { workspaceId, conversationId, visitorMessageId, flowId: result.flowId },
    "Flow answered the visitor message",
  );
  return { kind: "reply", text, escalated: stored.escalated };
}

/** What the visitor reads, or null when the AI should answer instead. */
async function replyText(
  ctx: FlowTurnContext,
  result: FlowTurnResult,
): Promise<string | null> {
  const text = result.texts.join("\n\n").trim();
  if (text) return text;
  // A handoff always tells the visitor what happens next.
  if (result.outcome === "handoff") return ctx.handoffNotice();
  return null;
}

/** No earlier visitor message in the conversation. */
async function isConversationStart(ctx: FlowTurnContext): Promise<boolean> {
  const startsWithConversation = ctx.flows.some(
    (flow) => flow.enabled && flow.trigger.type === "conversation_start",
  );
  if (!startsWithConversation || ctx.stored?.status === "waiting") {
    return false;
  }
  const { conversationId, visitorMessageId } = ctx.aiTurn;
  const [earlier] = await db
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "visitor"),
        ne(message.id, visitorMessageId),
        sql`${message.createdAt} <= (select m.created_at from message m where m.id = ${visitorMessageId})`,
      ),
    )
    .limit(1);
  return !earlier;
}

/** The flow state moves with the reply; other metadata keys are kept. */
async function storeFlowState(
  tx: AuditTx,
  ctx: FlowTurnContext,
  result: FlowTurnResult,
): Promise<void> {
  const { workspaceId, conversationId } = ctx.aiTurn;
  await tx
    .update(conversation)
    .set({
      metadata: sql`coalesce(${conversation.metadata}, '{}'::jsonb) || jsonb_build_object('flow', ${JSON.stringify(result.state)}::jsonb)`,
    })
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    );
  if (ctx.channel === "playground" || !result.state) return;
  const answered = result.saved.some((name) =>
    (LEAD_VARIABLES as readonly string[]).includes(name),
  );
  if (answered) await saveLead(tx, ctx, result.state);
}

/** Answers saved to `name`, `email` or `phone` become the lead's fields. */
async function saveLead(
  tx: AuditTx,
  ctx: FlowTurnContext,
  state: ConversationFlowState,
): Promise<void> {
  const { workspaceId, conversationId } = ctx.aiTurn;
  const [conv] = await tx
    .select({
      visitorId: conversation.visitorId,
      channel: conversation.channel,
      contactPhone: contact.phone,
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
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!conv) return;
  const { name, email, phone } = state.variables;
  const lead = {
    ...(name ? { name: name.slice(0, 200) } : {}),
    ...(email ? { email } : {}),
    // WhatsApp: the sender's number is the contact's verified phone.
    ...(conv.channel === "whatsapp" && conv.contactPhone
      ? { phone: conv.contactPhone }
      : phone
        ? { phone }
        : {}),
  };
  if (Object.keys(lead).length === 0) return;
  await upsertConversationLead(tx, {
    workspaceId,
    agentId: ctx.agentId,
    conversationId,
    visitorId: conv.visitorId,
    channel: conv.channel,
    lead,
    capture: { by: "flow" },
  });
}

/** A handoff node: the built-in handoff, as the AI's escalation does. */
async function handOff(
  tx: AuditTx,
  ctx: FlowTurnContext,
  flowId: string,
): Promise<boolean> {
  const { workspaceId, conversationId } = ctx.aiTurn;
  const [conv] = await tx
    .select({ status: conversation.status })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (conv?.status !== "active") return false;
  const reason = `flow:${flowId}`;
  await transitionConversation(
    {
      workspaceId,
      conversationId,
      event: "escalate",
      actor: { type: "system" },
      reason,
    },
    tx,
  );
  await tx.insert(notification).values({
    workspaceId,
    type: "escalation",
    title: "A conversation needs a teammate",
    body: `Reason: ${reason}`,
    resourceRef: conversationId,
  });
  return true;
}
