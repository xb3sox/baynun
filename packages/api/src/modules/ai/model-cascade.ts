/**
 * Model cascade (issue #610): a cheaper model answers first; the agent's own
 * model answers when the cheap one is unsure. Off unless AI_CASCADE_MODEL is
 * set and the agent is listed in AI_CASCADE_AGENT_IDS (or it is `*`).
 *
 * The cascade runs inside the model gateway, so every input check (abuse,
 * injection, refusal guard) has already run on the turn and every reply
 * check (screen, directives) still runs on the cheap model's reply.
 */

import type { CascadeEscalationReason } from "../core/contracts";

/** The cheap model writes only this when it cannot answer well. */
export const CASCADE_ESCALATE_MARKER = "[[ESCALATE]]";

export const CASCADE_INSTRUCTION = [
  "Answer confidence check:",
  `If you are not sure your answer is correct and complete (the sources do not settle it, the question is ambiguous or needs reasoning you cannot check, or the visitor is upset), reply with exactly ${CASCADE_ESCALATE_MARKER} and nothing else.`,
  "Otherwise answer normally.",
].join(" ");

export interface CascadeConfig {
  /** The cheap model; unset: the cascade is off everywhere. */
  cascadeModel: string | undefined;
  /** Agents the cascade runs for; `*` lists every agent. */
  cascadeAgentIds: ReadonlySet<string>;
}

/** Parses AI_CASCADE_AGENT_IDS: comma-separated agent ids, or `*`. */
export function parseCascadeAgentIds(
  raw: string | undefined,
): ReadonlySet<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

/**
 * The cheap model for an agent's turn, or undefined when the cascade is off
 * for it: not configured, the agent not listed, the agent already on the
 * cheap model, or a turn with tools (tool rounds are metered as one model,
 * and actions are decided by the agent's model).
 */
export function cascadeModelFor(input: {
  agentId: string;
  model: string;
  hasTools: boolean;
  config: CascadeConfig;
}): string | undefined {
  const { cascadeModel, cascadeAgentIds } = input.config;
  if (!cascadeModel || input.hasTools || cascadeModel === input.model) {
    return undefined;
  }
  return cascadeAgentIds.has("*") || cascadeAgentIds.has(input.agentId)
    ? cascadeModel
    : undefined;
}

/**
 * The confidence signal: the cheap model's own marker, plus the answers it
 * did not finish (length, content filter) or left empty. Null: it answers.
 */
export function judgeCascadeAnswer(answer: {
  text: string;
  finishReason: string;
  hasToolCalls: boolean;
}): CascadeEscalationReason | null {
  if (answer.hasToolCalls) return "tool-calls";
  if (answer.text.includes(CASCADE_ESCALATE_MARKER)) return "unsure";
  if (answer.finishReason !== "stop") return "unfinished";
  if (!answer.text.trim()) return "empty";
  return null;
}
