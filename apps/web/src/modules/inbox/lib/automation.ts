/**
 * Inbox automation (issue #479), pure UI rules: blank conditions and
 * actions for the editors, when a rule or macro may be saved, and how a run's
 * results read. The API stays the authority (it checks every id again).
 */
import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

type Automation = (typeof api.organizations)[":id"]["automation"];

export type AutomationRule = InferResponseType<
  Automation["rules"]["$get"],
  200
>["rules"][number];
export type AutomationMacro = InferResponseType<
  Automation["macros"]["$get"],
  200
>["macros"][number];
export type RuleRun = InferResponseType<
  Automation["rules"][":ruleId"]["runs"]["$get"],
  200
>["runs"][number];
export type AutomationCondition = AutomationRule["conditions"][number];
export type AutomationAction = AutomationRule["actions"][number];
export type ActionResult = RuleRun["results"][number];
export type RuleEvent = AutomationRule["event"];
export type ConditionType = AutomationCondition["type"];
export type ActionType = AutomationAction["type"];
export type Channel = Extract<
  AutomationCondition,
  { type: "channel" }
>["channels"][number];
export type Priority = Extract<
  AutomationAction,
  { type: "set_priority" }
>["priority"];

export const RULE_EVENTS = [
  "conversation_created",
  "message_received",
  "conversation_updated",
] as const satisfies readonly RuleEvent[];

export const CONDITION_TYPES = [
  "channel",
  "label",
  "priority",
  "text_contains",
  "business_hours",
] as const satisfies readonly ConditionType[];

export const ACTION_TYPES = [
  "assign_team",
  "assign_user",
  "add_label",
  "set_priority",
  "send_canned_reply",
  "resolve",
  "handoff",
] as const satisfies readonly ActionType[];

export const CHANNELS = [
  "widget",
  "hosted",
  "whatsapp",
  "email",
  "api",
  "playground",
] as const satisfies readonly Channel[];

export const PRIORITIES = [
  "urgent",
  "high",
  "normal",
  "low",
] as const satisfies readonly Priority[];

/** Same caps as the API (`automation-schema.ts`). */
export const MAX_CONDITIONS = 10;
export const MAX_ACTIONS = 10;
const MAX_TEXT_VALUES = 20;
const MAX_TEXT_LENGTH = 100;

export function blankCondition(type: ConditionType): AutomationCondition {
  switch (type) {
    case "channel":
      return { type, channels: [] };
    case "label":
      return { type, labelIds: [] };
    case "priority":
      return { type, priorities: [] };
    case "text_contains":
      return { type, values: [] };
    case "business_hours":
      return { type, within: true };
  }
}

export function blankAction(type: ActionType): AutomationAction {
  switch (type) {
    case "assign_team":
      return { type, teamId: "" };
    case "assign_user":
      return { type, userId: "" };
    case "add_label":
      return { type, labelId: "" };
    case "set_priority":
      return { type, priority: "high" };
    case "send_canned_reply":
      return { type, cannedResponseId: "" };
    case "resolve":
    case "handoff":
      return { type };
  }
}

export function isConditionComplete(condition: AutomationCondition): boolean {
  switch (condition.type) {
    case "channel":
      return condition.channels.length > 0;
    case "label":
      return condition.labelIds.length > 0;
    case "priority":
      return condition.priorities.length > 0;
    case "text_contains":
      return condition.values.length > 0;
    case "business_hours":
      return true;
  }
}

export function isActionComplete(action: AutomationAction): boolean {
  switch (action.type) {
    case "assign_team":
      return action.teamId !== "";
    case "assign_user":
      return action.userId !== "";
    case "add_label":
      return action.labelId !== "";
    case "send_canned_reply":
      return action.cannedResponseId !== "";
    case "set_priority":
    case "resolve":
    case "handoff":
      return true;
  }
}

export interface AutomationDraft {
  name: string;
  conditions: readonly AutomationCondition[];
  actions: readonly AutomationAction[];
}

/** A name, one to ten complete actions and at most ten complete conditions. */
export function canSave(draft: AutomationDraft): boolean {
  return (
    draft.name.trim().length > 0 &&
    draft.actions.length > 0 &&
    draft.actions.length <= MAX_ACTIONS &&
    draft.actions.every(isActionComplete) &&
    draft.conditions.length <= MAX_CONDITIONS &&
    draft.conditions.every(isConditionComplete)
  );
}

/**
 * "Text contains" words from a comma (Latin or Arabic) or line separated
 * list: trimmed, empty and repeated ones dropped, capped like the API.
 */
export function parseTextValues(text: string): string[] {
  const seen = new Set<string>();
  for (const part of text.split(/[,،\n]/)) {
    const value = part.trim().slice(0, MAX_TEXT_LENGTH);
    if (value) seen.add(value);
    if (seen.size === MAX_TEXT_VALUES) break;
  }
  return [...seen];
}

/** Adds or removes one value of a multi-choice condition. */
export function toggleValue<T extends string>(
  values: readonly T[],
  value: T,
): T[] {
  return values.includes(value)
    ? values.filter((v) => v !== value)
    : [...values, value];
}

export type SkipReason =
  | "teamGone"
  | "labelGone"
  | "cannedGone"
  | "assigneeInvalid"
  | "channelUnsupported"
  | "windowClosed"
  | "optedOut"
  | "notHumanHandled"
  | "invalidTransition"
  | "failed"
  | "other";

const SKIP_REASONS: Record<string, SkipReason> = {
  "automation.team_not_found": "teamGone",
  "automation.label_not_found": "labelGone",
  "automation.canned_response_not_found": "cannedGone",
  "inbox.invalid_assignee": "assigneeInvalid",
  "automation.channel_unsupported": "channelUnsupported",
  "whatsapp.outside_service_window": "windowClosed",
  "whatsapp.contact_opted_out": "optedOut",
  "conversation.not_human_handled": "notHumanHandled",
  "conversation.invalid_transition": "invalidTransition",
  "automation.action_failed": "failed",
};

/** Translation key (under `automation.skip`) for a skipped action's code. */
export function skipReasonOf(code: string | undefined): SkipReason {
  return (code && SKIP_REASONS[code]) || "other";
}

/** The actions that did not apply, for the run's toast or log entry. */
export function notApplied(results: readonly ActionResult[]): ActionResult[] {
  return results.filter(
    (r) => r.outcome === "skipped" || r.outcome === "failed",
  );
}
