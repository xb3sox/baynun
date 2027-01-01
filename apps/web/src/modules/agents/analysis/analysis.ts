import * as z from "zod";

/**
 * Conversation analysis settings (issue #477): custom fields the worker
 * extracts per conversation, triage rules on the extracted values, and the
 * negative-sentiment handoff (off by default). Saved on the agent, so they
 * apply on save. Limits mirror packages/api analysis/settings.ts.
 */
export const ANALYSIS_FIELD_TYPES = ["enum", "text", "number", "date"] as const;
export const ANALYSIS_PRIORITIES = ["urgent", "high", "normal", "low"] as const;
/** Values every analysis extracts; rules can match them too. */
export const BUILTIN_RULE_FIELDS = [
  "sentiment",
  "topic",
  "intent",
  "needs_follow_up",
] as const;
export const SENTIMENTS = ["positive", "neutral", "negative"] as const;
export const ANALYSIS_FIELDS_MAX = 10;
export const ANALYSIS_RULES_MAX = 20;
export const ANALYSIS_FIELD_NAME_MAX = 60;
export const ANALYSIS_ENUM_OPTIONS_MAX = 20;
export const ANALYSIS_ENUM_OPTION_MAX = 60;
export const ANALYSIS_RULE_VALUE_MAX = 100;
export const ANALYSIS_RULE_LABELS_MAX = 5;

export type AnalysisFieldType = (typeof ANALYSIS_FIELD_TYPES)[number];
export type AnalysisPriority = (typeof ANALYSIS_PRIORITIES)[number];

const savedFieldSchema = z.object({
  key: z.string(),
  name: z.string(),
  type: z.enum(ANALYSIS_FIELD_TYPES),
  options: z.array(z.string()).optional(),
});

const savedRuleSchema = z.object({
  field: z.string(),
  equals: z.string(),
  priority: z.enum(ANALYSIS_PRIORITIES).optional(),
  labelIds: z.array(z.string()).optional(),
});

/** `agent.analysisSettings` as GET /agents/:id returns it. */
export const savedAnalysisSettingsSchema = z.object({
  fields: z.array(savedFieldSchema),
  rules: z.array(savedRuleSchema),
  negativeSentimentHandoff: z.boolean(),
});

export type SavedAnalysisSettings = z.infer<typeof savedAnalysisSettingsSchema>;
/** What PATCH /agents/:id accepts under `analysisSettings`. */
export type AnalysisSettingsPatch = SavedAnalysisSettings;

export interface AnalysisFieldDraft {
  key: string;
  name: string;
  type: AnalysisFieldType;
  /** Enum options as typed: separated by commas or lines. */
  options: string;
}

export interface AnalysisRuleDraft {
  /** Row id for React keys only. */
  id: number;
  field: string;
  equals: string;
  priority: AnalysisPriority | "none";
  labelIds: string[];
}

export interface AnalysisDraft {
  fields: AnalysisFieldDraft[];
  rules: AnalysisRuleDraft[];
  negativeSentimentHandoff: boolean;
}

export type AnalysisPatchResult =
  | { ok: true; patch: AnalysisSettingsPatch | null }
  | {
      ok: false;
      error:
        | "fieldName"
        | "fieldNameTaken"
        | "enumOptions"
        | "ruleField"
        | "ruleValue"
        | "ruleAction";
      index: number;
    };

export function toAnalysisDraft(
  saved: SavedAnalysisSettings | null | undefined,
): AnalysisDraft {
  return {
    fields: (saved?.fields ?? []).map((field) => ({
      key: field.key,
      name: field.name,
      type: field.type,
      options: (field.options ?? []).join(", "),
    })),
    rules: (saved?.rules ?? []).map((rule, id) => ({
      id,
      field: rule.field,
      equals: rule.equals,
      priority: rule.priority ?? "none",
      labelIds: rule.labelIds ?? [],
    })),
    negativeSentimentHandoff: saved?.negativeSentimentHandoff ?? false,
  };
}

/** A new field's stable key (lowercase ASCII, as the API requires). */
export function newFieldKey(): string {
  return `f_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

/** Options split on commas (Latin or Arabic) and lines; no blanks or repeats. */
export function splitOptions(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,،\n]/)
        .map((option) => option.trim())
        .filter(Boolean),
    ),
  ];
}

/** The values a rule on `field` can take, when the set is closed. */
export function ruleValueChoices(
  field: string,
  fields: readonly AnalysisFieldDraft[],
): string[] | null {
  if (field === "sentiment") return [...SENTIMENTS];
  if (field === "needs_follow_up") return ["true", "false"];
  const custom = fields.find((item) => item.key === field);
  return custom?.type === "enum" ? splitOptions(custom.options) : null;
}

const fold = (value: string) => value.trim().toLocaleLowerCase();

/**
 * The ids of labels that still exist; all of them while the workspace's
 * labels are not loaded (`known` null). A deleted label is not shown, so it
 * is neither counted nor saved.
 */
export function existingLabelIds(
  ids: readonly string[],
  known: ReadonlySet<string> | null,
): string[] {
  return known ? ids.filter((id) => known.has(id)) : [...ids];
}

/**
 * Validates the draft; `patch: null` when nothing changed. Labels not in
 * `knownLabelIds` (deleted since) are dropped from the rules.
 */
export function buildAnalysisPatch(
  saved: SavedAnalysisSettings | null | undefined,
  draft: AnalysisDraft,
  knownLabelIds: ReadonlySet<string> | null = null,
): AnalysisPatchResult {
  const names = new Set<string>();
  const fields: SavedAnalysisSettings["fields"] = [];
  for (const [index, field] of draft.fields.entries()) {
    const name = field.name.trim();
    if (!name || name.length > ANALYSIS_FIELD_NAME_MAX) {
      return { ok: false, error: "fieldName", index };
    }
    if (names.has(fold(name))) {
      return { ok: false, error: "fieldNameTaken", index };
    }
    names.add(fold(name));
    if (field.type !== "enum") {
      fields.push({ key: field.key, name, type: field.type });
      continue;
    }
    const options = splitOptions(field.options);
    if (
      options.length === 0 ||
      options.length > ANALYSIS_ENUM_OPTIONS_MAX ||
      options.some((option) => option.length > ANALYSIS_ENUM_OPTION_MAX)
    ) {
      return { ok: false, error: "enumOptions", index };
    }
    fields.push({ key: field.key, name, type: "enum", options });
  }

  const known = new Set<string>([
    ...BUILTIN_RULE_FIELDS,
    ...fields.map((field) => field.key),
  ]);
  const rules: SavedAnalysisSettings["rules"] = [];
  for (const [index, rule] of draft.rules.entries()) {
    if (!known.has(rule.field)) {
      return { ok: false, error: "ruleField", index };
    }
    const equals = rule.equals.trim();
    const choices = ruleValueChoices(rule.field, draft.fields);
    if (
      !equals ||
      equals.length > ANALYSIS_RULE_VALUE_MAX ||
      (choices && !choices.some((choice) => fold(choice) === fold(equals)))
    ) {
      return { ok: false, error: "ruleValue", index };
    }
    const labelIds = [
      ...new Set(existingLabelIds(rule.labelIds, knownLabelIds)),
    ].slice(0, ANALYSIS_RULE_LABELS_MAX);
    if (rule.priority === "none" && labelIds.length === 0) {
      return { ok: false, error: "ruleAction", index };
    }
    rules.push({
      field: rule.field,
      equals,
      ...(rule.priority === "none" ? {} : { priority: rule.priority }),
      ...(labelIds.length > 0 ? { labelIds } : {}),
    });
  }

  const patch: AnalysisSettingsPatch = {
    fields,
    rules,
    negativeSentimentHandoff: draft.negativeSentimentHandoff,
  };
  const before = canonical(
    saved ?? { fields: [], rules: [], negativeSentimentHandoff: false },
  );
  return {
    ok: true,
    patch:
      JSON.stringify(canonical(patch)) === JSON.stringify(before)
        ? null
        : patch,
  };
}

/**
 * What is saved with the handoff on or off. The server refuses a deleted
 * label, so those go, and a rule that did nothing else goes with them.
 */
export function withHandoff(
  saved: SavedAnalysisSettings | null,
  negativeSentimentHandoff: boolean,
  knownLabelIds: ReadonlySet<string> | null,
): AnalysisSettingsPatch {
  return {
    fields: saved?.fields ?? [],
    rules: (saved?.rules ?? []).flatMap(({ labelIds = [], ...rule }) => {
      const kept = existingLabelIds(labelIds, knownLabelIds);
      if (!rule.priority && kept.length === 0) return [];
      return [{ ...rule, ...(kept.length > 0 ? { labelIds: kept } : {}) }];
    }),
    negativeSentimentHandoff,
  };
}

/** Fixed key order: stored JSON comes back with its keys reordered. */
function canonical(settings: SavedAnalysisSettings) {
  return {
    fields: settings.fields.map((field) => [
      field.key,
      field.name,
      field.type,
      field.options ?? [],
    ]),
    rules: settings.rules.map((rule) => [
      rule.field,
      rule.equals,
      rule.priority ?? null,
      rule.labelIds ?? [],
    ]),
    negativeSentimentHandoff: settings.negativeSentimentHandoff,
  };
}
