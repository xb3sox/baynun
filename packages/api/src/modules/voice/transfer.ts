/**
 * Hands a live call to a person (issue #528). When the conversation leaves
 * AI handling — the caller asked for a human, or a handoff rule fired, both
 * through the same escalation as text channels — the agent tells the caller
 * it is connecting them, rings the staff targets in order (a staff phone or
 * a teammate's browser) with a short summary, and logs the transfer in the
 * inbox thread. When no one answers, the caller leaves a voicemail and the
 * thread records a callback request, so nobody starts over.
 */
import { and, desc, eq, sql } from "@workspace/db";
import { conversation, message } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { recordVisitorMessage } from "../escalation/handoff";
import { OUT_OF_HOURS_REASON } from "../escalation/notice";

import type {
  CallTransport,
  TransferResult,
  TransferTarget,
} from "./providers";
import type { VoiceCallRow } from "./service";

/** How long each staff target rings before the next is tried. */
export const TRANSFER_RING_MS = 25_000;

/** Caller utterances quoted in the summary (most recent). */
const SUMMARY_UTTERANCES = 3;
const MAX_SUMMARY_CHARS = 400;
const MAX_VOICEMAIL_CHARS = 2_000;

const PROMPTS = {
  ar: {
    connecting: "لحظة من فضلك، أحوّلك الآن لأحد الموظفين.",
    voicemail:
      "للأسف لا أحد متاح الآن. اترك رسالتك بعد هذه الرسالة وسنعاود الاتصال بك.",
    thanks: "وصلت رسالتك، وسنتصل بك. مع السلامة.",
  },
  en: {
    connecting: "One moment please, I'm connecting you to a team member.",
    voicemail:
      "Sorry, no one is available right now. Please leave your message and we'll call you back.",
    thanks: "Got your message. We'll call you back. Goodbye.",
  },
} as const;

export type TransferPrompts = (typeof PROMPTS)[keyof typeof PROMPTS];

/** What the agent says around a transfer, in the call's language. */
export function transferPromptsOf(language: string): TransferPrompts {
  return language.startsWith("en") ? PROMPTS.en : PROMPTS.ar;
}

export interface CallHandoffState {
  /** The conversation left AI handling: a person should take the call. */
  needsHuman: boolean;
  assignedUserId: string | null;
  /** The business is closed: no one is there to ring. */
  isAfterHours: boolean;
}

/** The call's conversation handoff state; null when it has none. */
export async function getCallHandoffState(
  call: VoiceCallRow,
): Promise<CallHandoffState | null> {
  if (!call.conversationId) return null;
  const [row] = await db
    .select({
      handlingMode: conversation.handlingMode,
      assignedUserId: conversation.assignedUserId,
      reason: conversation.escalationReason,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, call.conversationId),
        eq(conversation.workspaceId, call.workspaceId),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    needsHuman: row.handlingMode === "human",
    assignedUserId: row.assignedUserId,
    isAfterHours: row.reason === OUT_OF_HOURS_REASON,
  };
}

/** Staff to ring: the teammate the handoff assigned, in their browser. */
export function defaultTransferTargets(
  state: CallHandoffState,
): TransferTarget[] {
  return state.assignedUserId
    ? [{ kind: "browser", userId: state.assignedUserId }]
    : [];
}

/** The caller's latest utterances, oldest first. */
export async function loadCallUtterances(
  call: VoiceCallRow,
  limit = SUMMARY_UTTERANCES,
): Promise<string[]> {
  if (!call.conversationId) return [];
  const rows = await db
    .select({ content: message.content })
    .from(message)
    .where(
      and(
        eq(message.conversationId, call.conversationId),
        eq(message.senderType, "visitor"),
      ),
    )
    .orderBy(desc(message.createdAt))
    .limit(limit);
  return rows.map((r) => r.content).reverse();
}

/**
 * A short, language-neutral summary for the person taking the call: who
 * is calling and what they last said (quoted as spoken).
 */
export function buildTransferSummary(input: {
  fromNumber: string;
  utterances: readonly string[];
}): string {
  const said = input.utterances
    .map((u) => u.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((u) => `“${u}”`);
  const summary = [input.fromNumber, ...said].join(" · ");
  return summary.length > MAX_SUMMARY_CHARS
    ? `${summary.slice(0, MAX_SUMMARY_CHARS - 1)}…`
    : summary;
}

export type TransferOutcome =
  | { connected: true; target: TransferTarget }
  | {
      connected: false;
      reason: "unsupported" | "no_target" | "caller_hung_up" | TransferFailure;
    };

type TransferFailure = Extract<TransferResult, { answered: false }>["reason"];

/** Rings each target in turn; the first to answer takes the call. */
export async function transferToStaff(
  transport: CallTransport,
  targets: readonly TransferTarget[],
  summary: string,
  signal?: AbortSignal,
): Promise<TransferOutcome> {
  if (!transport.transfer) return { connected: false, reason: "unsupported" };
  if (targets.length === 0) return { connected: false, reason: "no_target" };
  let reason: TransferFailure = "no_answer";
  for (const target of targets) {
    if (signal?.aborted) break;
    try {
      const result = await transport.transfer(target, {
        summary,
        timeoutMs: TRANSFER_RING_MS,
        signal,
      });
      if (result.answered) return { connected: true, target };
      reason = result.reason;
    } catch {
      reason = "failed";
    }
  }
  return {
    connected: false,
    reason: signal?.aborted ? "caller_hung_up" : reason,
  };
}

/**
 * Logs the transfer in the call's inbox thread: who took it, or that no one
 * answered and the caller is waiting for a callback.
 */
export async function logCallTransfer(
  call: VoiceCallRow,
  outcome: TransferOutcome,
  summary: string,
  now: Date = new Date(),
): Promise<void> {
  if (!call.conversationId) return;
  const callback =
    call.fromNumber === "anonymous" ? null : { number: call.fromNumber };
  await db.transaction(async (tx) => {
    await tx.insert(message).values({
      conversationId: call.conversationId as string,
      senderType: "system",
      content: outcome.connected
        ? "Call transferred to a team member."
        : "No one answered the transfer. The caller asked for a callback.",
      metadata: {
        voiceTransfer: outcome.connected
          ? {
              callId: call.id,
              status: "connected",
              target: outcome.target,
              summary,
            }
          : {
              callId: call.id,
              status: "no_answer",
              reason: outcome.reason,
              callback,
              summary,
            },
      },
      createdAt: sql`clock_timestamp()`,
    });
    await tx
      .update(conversation)
      .set({ lastMessageAt: now })
      .where(eq(conversation.id, call.conversationId as string));
  });
}

/** Stores the caller's voicemail (its transcript) in the call's thread. */
export async function storeVoicemail(
  call: VoiceCallRow,
  text: string,
  turn: number,
): Promise<void> {
  const content = text.trim().slice(0, MAX_VOICEMAIL_CHARS);
  if (!call.conversationId || !content) return;
  await recordVisitorMessage({
    workspaceId: call.workspaceId,
    conversationId: call.conversationId,
    content,
    providerMessageId: `voice:${call.id}:${turn}`,
    metadata: {
      channel: "voice",
      type: "text",
      voice: { callId: call.id, voicemail: true },
    },
  });
}
