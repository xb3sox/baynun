/**
 * Rule conditions (issue #479), pure: the worker loads the facts, this
 * decides. All of a rule's conditions must hold; a rule with none always
 * runs on its event.
 */
import type {
  AutomationCondition,
  conversationChannelEnum,
  conversationPriorityEnum,
} from "@workspace/db/schema";

export interface AutomationFacts {
  channel: (typeof conversationChannelEnum.enumValues)[number];
  priority: (typeof conversationPriorityEnum.enumValues)[number];
  labelIds: readonly string[];
  /** The event's visitor message, else the latest one (null: none yet). */
  text: string | null;
  /** Whether the agent's business hours are open at the event's time. */
  withinBusinessHours: boolean;
}

const DIACRITICS = /[ً-ٰٟۖ-ۭ]/g;
const ARABIC_INDIC = /[٠-٩]/g;
const EXTENDED_INDIC = /[۰-۹]/g;

/**
 * Folds text for "contains": case, Arabic diacritics and tatweel, alef, yeh
 * and teh-marbuta variants, Arabic-Indic digits and runs of spaces (the same
 * folding as the inbox's canned-reply search).
 */
export function foldText(text: string): string {
  // Digits first: the diacritics range spans the Arabic-Indic digits.
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(EXTENDED_INDIC, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(DIACRITICS, "")
    .replace(/ـ/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchesCondition(
  condition: AutomationCondition,
  facts: AutomationFacts,
): boolean {
  switch (condition.type) {
    case "channel":
      return condition.channels.includes(facts.channel);
    case "label":
      return condition.labelIds.some((id) => facts.labelIds.includes(id));
    case "priority":
      return condition.priorities.includes(facts.priority);
    case "text_contains": {
      if (facts.text === null) return false;
      const haystack = foldText(facts.text);
      return condition.values.some((value) => {
        const needle = foldText(value);
        return needle.length > 0 && haystack.includes(needle);
      });
    }
    case "business_hours":
      return condition.within === facts.withinBusinessHours;
  }
}

export function matchesConditions(
  conditions: readonly AutomationCondition[],
  facts: AutomationFacts,
): boolean {
  return conditions.every((condition) => matchesCondition(condition, facts));
}

/** Which facts a rule needs, so the worker loads only those. */
export function neededFacts(conditions: readonly AutomationCondition[]): {
  labels: boolean;
  text: boolean;
  businessHours: boolean;
} {
  const types = new Set(conditions.map((c) => c.type));
  return {
    labels: types.has("label"),
    text: types.has("text_contains"),
    businessHours: types.has("business_hours"),
  };
}
