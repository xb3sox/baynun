/**
 * Conversation outcome (issue #607): the analysis model proposes how the
 * conversation ended, and what the database knows overrides it. A person
 * who took part makes it `escalated`, an appointment request `booked`, a
 * captured lead `lead`; the unresolved signals (the latest AI reply was a
 * refusal, the same signal that records an unresolved inquiry, or the
 * customer still needs a follow-up) make it `unresolved`. Pure: the job
 * loads the signals, the offline eval feeds them from a fixture.
 */
import type { TranscriptLine } from "./extract";
import type { ConversationOutcome } from "@workspace/db/schema";

/** What the database knows about the conversation when it is analysed. */
export interface OutcomeSignals {
  /** A handoff to a person, or a staff reply. */
  humanInvolved: boolean;
  /** An appointment request was captured in it. */
  appointmentRequested: boolean;
  /** A lead was captured in it. */
  leadCaptured: boolean;
  /** The latest AI reply was a refusal (the unresolved-inquiry signal). */
  lastReplyRefused: boolean;
}

export function deriveConversationOutcome(input: {
  /** The model's proposal. */
  model: ConversationOutcome;
  needsFollowUp: boolean;
  signals: OutcomeSignals;
}): ConversationOutcome {
  const { model, needsFollowUp, signals } = input;
  if (signals.humanInvolved) return "escalated";
  if (signals.appointmentRequested) return "booked";
  if (signals.leadCaptured) return "lead";
  // Referred elsewhere without a handoff: nobody here took it over.
  if (model === "escalated") return "unresolved";
  // The AI could not answer the latest question: not resolved, not pending.
  if (signals.lastReplyRefused && (model === "resolved" || model === "ongoing"))
    return "unresolved";
  // The customer still waits on the business: not resolved.
  if (needsFollowUp && model === "resolved") return "unresolved";
  return model;
}

/** Whether the transcript's latest AI reply was a refusal. */
export function lastReplyRefused(
  transcript: readonly TranscriptLine[],
): boolean {
  const replies = transcript.filter((line) => line.role === "agent");
  return replies.at(-1)?.refused === true;
}
