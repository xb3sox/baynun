/**
 * The `system` message each handoff transition writes (issue #54; issue #519
 * reads them back). A leaf module (no runtime imports), so modules the state
 * machine itself imports, such as the inbox SLAs, can read the conversation's
 * episodes too.
 */
import type { HandoffEvent } from "./handoff";

const WAITING_MESSAGE =
  "Handoff requested: waiting for a teammate. AI replies paused.";

export const SYSTEM_MESSAGES: Record<HandoffEvent, string> = {
  escalate: WAITING_MESSAGE,
  // The same wait for a person, so every reader of the history knows it.
  release: WAITING_MESSAGE,
  external_escalate:
    "Handed off to the external support inbox. AI replies paused.",
  takeover: "A teammate took over the conversation. AI replies paused.",
  resume_ai: "AI replies resumed.",
  close: "Conversation resolved.",
  reopen: "Conversation reopened by a new visitor message. AI replies resumed.",
  reopen_merged:
    "Merged conversation reopened by a new visitor message: waiting for a teammate. AI replies paused.",
};

/** A teammate reopening gets its own text, so the two causes stay distinguishable. */
export const STAFF_REOPEN_MESSAGE =
  "Conversation reopened by a teammate. AI replies resumed.";

/**
 * The `system` messages a reopen writes: what came before one belongs to an
 * earlier episode of the conversation (issue #477's sentiment handoff).
 */
export const REOPEN_SYSTEM_MESSAGES: readonly string[] = [
  SYSTEM_MESSAGES.reopen,
  SYSTEM_MESSAGES.reopen_merged,
  STAFF_REOPEN_MESSAGE,
];

/**
 * The `system` messages of the only ways into `waiting` (a released chat has
 * the text of `escalate`): the latest one is
 * when the current wait started (the inbox order, issue #1058). A child
 * ticket is created waiting and has none.
 */
export const WAIT_START_SYSTEM_MESSAGES: readonly string[] = [
  SYSTEM_MESSAGES.escalate,
  SYSTEM_MESSAGES.reopen_merged,
];

/**
 * The `system` messages of the only ways out of the human queue (handed back
 * to the AI, resolved): what came before the latest one belongs to an
 * earlier stay in the queue (issue #521's SLA cycles).
 */
export const QUEUE_EXIT_SYSTEM_MESSAGES: readonly string[] = [
  SYSTEM_MESSAGES.resume_ai,
  SYSTEM_MESSAGES.close,
];
