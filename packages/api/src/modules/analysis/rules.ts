/**
 * Triage rules (issue #477): the owner's rules set a conversation's
 * priority and add labels from the extracted values. Only rules that newly
 * match (they did not match the previous analysis) act, so a priority or
 * label a teammate changed is not overwritten by the next analysis of the
 * same conversation.
 */
import { normalizeInquiryQuestion } from "../agents/inquiry";

import type { ExtractedAnalysis } from "./extract";
import type { AgentAnalysisRule } from "@workspace/db/schema";

type Priority = NonNullable<AgentAnalysisRule["priority"]>;

/** Most urgent first. */
const PRIORITY_ORDER: readonly Priority[] = ["urgent", "high", "normal", "low"];

/** Field → comparable value (case, spacing and Arabic spelling folded). */
export type AnalysisRuleValues = Record<string, string | null>;

const fold = (value: string) => normalizeInquiryQuestion(value);

export function analysisRuleValues(
  analysis: Pick<
    ExtractedAnalysis,
    "sentiment" | "intent" | "topic" | "needsFollowUp" | "fields"
  >,
): AnalysisRuleValues {
  const values: AnalysisRuleValues = {
    sentiment: analysis.sentiment,
    intent: fold(analysis.intent),
    topic: fold(analysis.topic),
    needs_follow_up: String(analysis.needsFollowUp),
  };
  for (const [key, field] of Object.entries(analysis.fields)) {
    values[key] = field.value === null ? null : fold(String(field.value));
  }
  return values;
}

function matches(rule: AgentAnalysisRule, values: AnalysisRuleValues | null) {
  const value = values?.[rule.field];
  return value !== null && value !== undefined && value === fold(rule.equals);
}

/**
 * What the newly matching rules do: the most urgent priority any of them
 * sets (null: leave it) and every label they add, in rule order.
 */
export function triageFromRules(
  rules: AgentAnalysisRule[],
  previous: AnalysisRuleValues | null,
  next: AnalysisRuleValues,
): { priority: Priority | null; labelIds: string[] } {
  const fired = rules.filter(
    (rule) => matches(rule, next) && !matches(rule, previous),
  );
  const priorities = new Set(
    fired.flatMap((rule) => (rule.priority ? [rule.priority] : [])),
  );
  const priority =
    PRIORITY_ORDER.find((level) => priorities.has(level)) ?? null;
  return {
    priority,
    labelIds: [...new Set(fired.flatMap((rule) => rule.labelIds ?? []))],
  };
}
