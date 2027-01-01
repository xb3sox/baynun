"use client";

import { useTranslation } from "@workspace/i18n";

import type { AnalysisFieldDraft } from "./analysis";

const BUILTIN_LABEL_KEYS = {
  sentiment: "agents.behaviour.analysis.builtin.sentiment",
  topic: "agents.behaviour.analysis.builtin.topic",
  intent: "agents.behaviour.analysis.builtin.intent",
  needs_follow_up: "agents.behaviour.analysis.builtin.needs_follow_up",
} as const;

const SENTIMENT_LABEL_KEYS = {
  positive: "analytics.insights.sentiment.positive",
  neutral: "analytics.insights.sentiment.neutral",
  negative: "analytics.insights.sentiment.negative",
} as const;

const isKeyOf = <T extends object>(
  map: T,
  key: string,
): key is Extract<keyof T, string> => Object.hasOwn(map, key);

/** The words for what a rule looks at and the value it waits for. */
export function useAnalysisNames(
  fields: readonly Pick<AnalysisFieldDraft, "key" | "name">[],
) {
  const { t } = useTranslation("dashboard");
  return {
    fieldName: (key: string): string =>
      isKeyOf(BUILTIN_LABEL_KEYS, key)
        ? t(BUILTIN_LABEL_KEYS[key])
        : fields.find((field) => field.key === key)?.name.trim() ||
          t("agents.behaviour.analysis.fields.unnamed"),
    valueName: (field: string, value: string): string => {
      if (field === "sentiment" && isKeyOf(SENTIMENT_LABEL_KEYS, value)) {
        return t(SENTIMENT_LABEL_KEYS[value]);
      }
      if (field === "needs_follow_up") {
        return t(
          `agents.behaviour.analysis.rules.${value === "true" ? "yes" : "no"}`,
        );
      }
      return value;
    },
  };
}
