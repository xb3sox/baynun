/**
 * Conversation analysis settings per agent (issue #477): the owner's custom
 * fields, triage rules and the negative-sentiment handoff (off by default).
 * Saved on the agent through PATCH /agents/:id; the web editor mirrors the
 * limits in apps/web agents/analysis/analysis.ts.
 */
import * as z from "zod";

import {
  ANALYSIS_FIELD_TYPES,
  CONVERSATION_SENTIMENTS,
  conversationPriorityEnum,
} from "@workspace/db/schema";

import type {
  AgentAnalysisRule,
  AgentAnalysisSettings,
} from "@workspace/db/schema";

/** Values every analysis extracts; rules can match them too. */
export const BUILTIN_ANALYSIS_FIELDS = [
  "sentiment",
  "intent",
  "topic",
  "needs_follow_up",
] as const;

export const ANALYSIS_FIELDS_MAX = 10;
export const ANALYSIS_RULES_MAX = 20;
export const ANALYSIS_FIELD_NAME_MAX = 60;
export const ANALYSIS_ENUM_OPTIONS_MAX = 20;
export const ANALYSIS_ENUM_OPTION_MAX = 60;
export const ANALYSIS_RULE_VALUE_MAX = 100;
export const ANALYSIS_RULE_LABELS_MAX = 5;

/** Lowercase ASCII, so it is a safe JSON-schema property name. */
const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{1,31}$/;

export const DEFAULT_ANALYSIS_SETTINGS: AgentAnalysisSettings = {
  fields: [],
  rules: [],
  negativeSentimentHandoff: false,
};

const fieldSchema = z.object({
  key: z.string().regex(FIELD_KEY_PATTERN),
  name: z.string().trim().min(1).max(ANALYSIS_FIELD_NAME_MAX),
  type: z.enum(ANALYSIS_FIELD_TYPES),
  options: z
    .array(z.string().trim().min(1).max(ANALYSIS_ENUM_OPTION_MAX))
    .max(ANALYSIS_ENUM_OPTIONS_MAX)
    .optional(),
});

const ruleSchema = z.object({
  field: z.string().min(1).max(32),
  equals: z.string().trim().min(1).max(ANALYSIS_RULE_VALUE_MAX),
  priority: z.enum(conversationPriorityEnum.enumValues).optional(),
  labelIds: z
    .array(z.string().trim().min(1).max(128))
    .max(ANALYSIS_RULE_LABELS_MAX)
    .optional(),
});

const fold = (value: string) => value.trim().toLocaleLowerCase();

/** The values a rule on `field` can match, when the set is closed. */
function closedValues(
  field: string,
  fields: z.infer<typeof fieldSchema>[],
): readonly string[] | null {
  if (field === "sentiment") return CONVERSATION_SENTIMENTS;
  if (field === "needs_follow_up") return ["true", "false"];
  const custom = fields.find((f) => f.key === field);
  return custom?.type === "enum" ? (custom.options ?? []) : null;
}

/** What PATCH /agents/:id accepts under `analysisSettings`. */
export const analysisSettingsSchema = z
  .object({
    fields: z.array(fieldSchema).max(ANALYSIS_FIELDS_MAX),
    rules: z.array(ruleSchema).max(ANALYSIS_RULES_MAX),
    negativeSentimentHandoff: z.boolean(),
  })
  .superRefine((settings, ctx) => {
    const keys = new Set<string>();
    const names = new Set<string>();
    settings.fields.forEach((field, index) => {
      if (
        (BUILTIN_ANALYSIS_FIELDS as readonly string[]).includes(field.key) ||
        keys.has(field.key)
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Field keys must be unique and not a built-in field",
          path: ["fields", index, "key"],
        });
      }
      if (names.has(fold(field.name))) {
        ctx.addIssue({
          code: "custom",
          message: "Field names must be unique",
          path: ["fields", index, "name"],
        });
      }
      keys.add(field.key);
      names.add(fold(field.name));
      const options = field.options ?? [];
      if (
        field.type === "enum" &&
        (options.length === 0 ||
          new Set(options.map(fold)).size !== options.length)
      ) {
        ctx.addIssue({
          code: "custom",
          message: "An enum field needs distinct options",
          path: ["fields", index, "options"],
        });
      }
    });
    settings.rules.forEach((rule, index) => {
      const known =
        (BUILTIN_ANALYSIS_FIELDS as readonly string[]).includes(rule.field) ||
        keys.has(rule.field);
      if (!known) {
        ctx.addIssue({
          code: "custom",
          message: "Unknown field",
          path: ["rules", index, "field"],
        });
        return;
      }
      const allowed = closedValues(rule.field, settings.fields);
      if (allowed && !allowed.some((v) => fold(v) === fold(rule.equals))) {
        ctx.addIssue({
          code: "custom",
          message: "Not a value this field can take",
          path: ["rules", index, "equals"],
        });
      }
      if (!rule.priority && !rule.labelIds?.length) {
        ctx.addIssue({
          code: "custom",
          message: "A rule needs a priority or a label",
          path: ["rules", index],
        });
      }
    });
  })
  .transform((settings): AgentAnalysisSettings => ({
    fields: settings.fields.map((field) =>
      field.type === "enum"
        ? { ...field, options: field.options ?? [] }
        : { key: field.key, name: field.name, type: field.type },
    ),
    rules: settings.rules.map((rule) => ({
      field: rule.field,
      equals: rule.equals,
      ...(rule.priority ? { priority: rule.priority } : {}),
      ...(rule.labelIds?.length
        ? { labelIds: [...new Set(rule.labelIds)] }
        : {}),
    })),
    negativeSentimentHandoff: settings.negativeSentimentHandoff,
  }));

/** The saved settings, or the defaults (nothing custom, handoff off). */
export function resolveAnalysisSettings(
  saved: AgentAnalysisSettings | null | undefined,
): AgentAnalysisSettings {
  return saved ?? DEFAULT_ANALYSIS_SETTINGS;
}

/** Every label id the rules add (to check they are the workspace's). */
export function ruleLabelIds(settings: AgentAnalysisSettings): string[] {
  return [...new Set(settings.rules.flatMap((rule) => rule.labelIds ?? []))];
}

/**
 * The settings without `labelId` (a deleted label): rules stop adding it,
 * and a rule left with nothing to do is dropped. Null when unchanged.
 */
export function withoutRuleLabel(
  settings: AgentAnalysisSettings,
  labelId: string,
): AgentAnalysisSettings | null {
  if (!ruleLabelIds(settings).includes(labelId)) return null;
  const rules = settings.rules.flatMap((rule): AgentAnalysisRule[] => {
    const labelIds = (rule.labelIds ?? []).filter((id) => id !== labelId);
    if (!rule.priority && labelIds.length === 0) return [];
    return [
      {
        field: rule.field,
        equals: rule.equals,
        ...(rule.priority ? { priority: rule.priority } : {}),
        ...(labelIds.length > 0 ? { labelIds } : {}),
      },
    ];
  });
  return { ...settings, rules };
}
