import { useTranslation } from "@workspace/i18n";

import { isolate } from "~/modules/common/records/format";

import { isConditionComplete } from "../../lib/automation";

import type {
  AutomationAction,
  AutomationCondition,
  AutomationRule,
} from "../../lib/automation";

/** "When a message arrives and the channel is WhatsApp, ask for a person" */
export function useRuleSentence() {
  const { t, i18n } = useTranslation("dashboard");
  const oneOf = (values: readonly string[]) =>
    new Intl.ListFormat(i18n.language, { type: "disjunction" }).format(values);
  const priority = (value: keyof typeof PRIORITY_KEYS) =>
    t(PRIORITY_KEYS[value]).toLocaleLowerCase(i18n.language);

  const conditionText = (condition: AutomationCondition) => {
    switch (condition.type) {
      case "channel":
        return t("automation.sentence.if.channel", {
          value: oneOf(
            condition.channels.map((name) => t(`inbox.channels.${name}`)),
          ),
        });
      case "label":
        return t("automation.sentence.if.label");
      case "priority":
        return t("automation.sentence.if.priority", {
          value: oneOf(condition.priorities.map(priority)),
        });
      case "text_contains":
        return t("automation.sentence.if.text", {
          value: oneOf(
            condition.values.map((value) =>
              t("automation.sentence.quote", { value: isolate(value) }),
            ),
          ),
        });
      case "business_hours":
        return t(
          condition.within
            ? "automation.sentence.if.within"
            : "automation.sentence.if.outside",
        );
    }
  };
  const actionText = (action: AutomationAction) =>
    action.type === "set_priority"
      ? t("automation.sentence.do.set_priority", {
          value: priority(action.priority),
        })
      : t(`automation.sentence.do.${action.type}`);

  return ({
    event,
    conditions,
    actions,
  }: Pick<AutomationRule, "event" | "conditions" | "actions">) => {
    const complete = conditions.filter(isConditionComplete);
    const [only] = complete;
    const parts = {
      event: t(`automation.sentence.on.${event}`),
      actions: new Intl.ListFormat(i18n.language, {
        type: "conjunction",
      }).format(actions.map(actionText)),
    };
    if (!only) return t("automation.sentence.always", parts);
    return t("automation.sentence.when", {
      ...parts,
      condition:
        complete.length === 1
          ? conditionText(only)
          : t("automation.sentence.if.count", { count: complete.length }),
    });
  };
}

const PRIORITY_KEYS = {
  urgent: "automation.priorities.urgent",
  high: "automation.priorities.high",
  normal: "automation.priorities.normal",
  low: "automation.priorities.low",
} as const;
