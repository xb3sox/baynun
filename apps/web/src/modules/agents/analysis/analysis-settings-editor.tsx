"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { FieldDescription, FieldError } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Switch } from "@workspace/ui-web/switch";

import { inbox } from "~/modules/inbox/lib/api";
import { labelDotClass } from "~/modules/inbox/lib/labels";

import { BehaviourCard, BehaviourSaveRow } from "../behaviour/behaviour-card";
import { useSaveBehaviour } from "../behaviour/use-save-behaviour";
import {
  ANALYSIS_ENUM_OPTION_MAX,
  ANALYSIS_FIELD_NAME_MAX,
  ANALYSIS_FIELD_TYPES,
  ANALYSIS_FIELDS_MAX,
  ANALYSIS_PRIORITIES,
  ANALYSIS_RULE_LABELS_MAX,
  ANALYSIS_RULE_VALUE_MAX,
  ANALYSIS_RULES_MAX,
  BUILTIN_RULE_FIELDS,
  buildAnalysisPatch,
  existingLabelIds,
  newFieldKey,
  ruleValueChoices,
  toAnalysisDraft,
} from "./analysis";

import type {
  AnalysisDraft,
  AnalysisFieldDraft,
  AnalysisPatchResult,
  AnalysisRuleDraft,
  SavedAnalysisSettings,
} from "./analysis";

const ID = "behaviour-analysis";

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

type DraftError = Extract<AnalysisPatchResult, { ok: false }>;

/**
 * Conversation analysis (issue #477): the values the worker extracts per
 * conversation beyond sentiment, intent and topic, the rules that set
 * priority and labels from them, and the negative-sentiment handoff.
 */
export function AnalysisSettingsEditor({
  orgId,
  agentId,
  saved,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  saved: SavedAnalysisSettings | null;
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const [draft, setDraft] = useState<AnalysisDraft>(() =>
    toAnalysisDraft(saved),
  );
  const nextRuleId = useRef(draft.rules.length);
  const [error, setError] = useState<DraftError | null>(null);
  const labelsQuery = useQuery({
    ...inbox.queries.labels(orgId),
    enabled: !!orgId,
  });
  const labels = labelsQuery.data?.labels ?? [];
  // Null until loaded: a rule's labels are kept until the list says which
  // were deleted.
  const knownLabelIds = labelsQuery.data
    ? new Set(labels.map((item) => item.id))
    : null;
  const mutation = useSaveBehaviour({
    orgId,
    agentId,
    savedTitle: t("agents.behaviour.analysis.saved"),
  });

  const update = (patch: Partial<AnalysisDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setError(null);
  };
  const setField = (index: number, patch: Partial<AnalysisFieldDraft>) =>
    update({
      fields: draft.fields.map((field, i) =>
        i === index ? { ...field, ...patch } : field,
      ),
    });
  const setRule = (index: number, patch: Partial<AnalysisRuleDraft>) =>
    update({
      rules: draft.rules.map((rule, i) =>
        i === index ? { ...rule, ...patch } : rule,
      ),
    });

  const fieldName = (key: string) =>
    isKeyOf(BUILTIN_LABEL_KEYS, key)
      ? t(BUILTIN_LABEL_KEYS[key])
      : draft.fields.find((field) => field.key === key)?.name.trim() ||
        t("agents.behaviour.analysis.fields.unnamed");
  const ruleFieldItems = [
    ...BUILTIN_RULE_FIELDS.map((key) => ({
      value: key,
      label: fieldName(key),
    })),
    ...draft.fields.map((field) => ({
      value: field.key,
      label: fieldName(field.key),
    })),
  ];
  const valueLabel = (field: string, value: string): string => {
    if (field === "sentiment" && isKeyOf(SENTIMENT_LABEL_KEYS, value)) {
      return t(SENTIMENT_LABEL_KEYS[value]);
    }
    if (field === "needs_follow_up") {
      return t(
        `agents.behaviour.analysis.rules.${value === "true" ? "yes" : "no"}`,
      );
    }
    return value;
  };
  const errorText = error
    ? t(`agents.behaviour.analysis.errors.${error.error}`, {
        number: error.index + 1,
        max: ANALYSIS_FIELD_NAME_MAX,
      })
    : null;

  return (
    <BehaviourCard
      id={ID}
      title={t("agents.behaviour.analysis.title")}
      description={t("agents.behaviour.analysis.description")}
    >
      <form
        noValidate
        aria-labelledby={`${ID}-title`}
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (mutation.isPending) return;
          const result = buildAnalysisPatch(saved, draft, knownLabelIds);
          if (!result.ok) {
            setError(result);
            return;
          }
          if (result.patch) mutation.mutate({ analysisSettings: result.patch });
        }}
      >
        <fieldset disabled={!canEdit} className="flex flex-col gap-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${ID}-handoff`}>
                {t("agents.behaviour.analysis.handoff.label")}
              </Label>
              <p
                id={`${ID}-handoff-hint`}
                className="text-muted-foreground text-xs"
              >
                {t("agents.behaviour.analysis.handoff.hint")}
              </p>
            </div>
            <Switch
              id={`${ID}-handoff`}
              checked={draft.negativeSentimentHandoff}
              disabled={!canEdit}
              aria-describedby={`${ID}-handoff-hint`}
              onCheckedChange={(negativeSentimentHandoff) =>
                update({ negativeSentimentHandoff })
              }
            />
          </div>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">
              {t("agents.behaviour.analysis.fields.legend")}
            </legend>
            <p className="text-muted-foreground text-xs">
              {t("agents.behaviour.analysis.fields.hint", {
                max: ANALYSIS_FIELDS_MAX,
              })}
            </p>
            {draft.fields.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("agents.behaviour.analysis.fields.empty")}
              </p>
            ) : (
              <ol className="flex flex-col gap-2">
                {draft.fields.map((field, index) => {
                  const number = index + 1;
                  const isInvalid =
                    error?.index === index &&
                    error.error !== "ruleField" &&
                    error.error !== "ruleValue" &&
                    error.error !== "ruleAction";
                  return (
                    <li
                      key={field.key}
                      className="bg-muted/60 flex flex-col gap-2 rounded-lg p-3 sm:flex-row sm:items-start"
                    >
                      <Input
                        dir="auto"
                        maxLength={ANALYSIS_FIELD_NAME_MAX}
                        value={field.name}
                        aria-invalid={isInvalid || undefined}
                        aria-label={t("agents.behaviour.analysis.fields.name", {
                          number,
                        })}
                        placeholder={t(
                          "agents.behaviour.analysis.fields.namePlaceholder",
                        )}
                        onChange={(event) =>
                          setField(index, { name: event.target.value })
                        }
                      />
                      <Select
                        items={ANALYSIS_FIELD_TYPES.map((type) => ({
                          value: type,
                          label: t(`agents.behaviour.analysis.types.${type}`),
                        }))}
                        value={field.type}
                        disabled={!canEdit}
                        onValueChange={(type) => {
                          if (type) setField(index, { type });
                        }}
                      >
                        <SelectTrigger
                          className="w-full sm:w-36"
                          aria-label={t(
                            "agents.behaviour.analysis.fields.type",
                            { number },
                          )}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent align="start">
                          {ANALYSIS_FIELD_TYPES.map((type) => (
                            <SelectItem key={type} value={type}>
                              {t(`agents.behaviour.analysis.types.${type}`)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {field.type === "enum" && (
                        <Input
                          dir="auto"
                          maxLength={ANALYSIS_ENUM_OPTION_MAX * 20}
                          value={field.options}
                          aria-invalid={
                            (isInvalid && error?.error === "enumOptions") ||
                            undefined
                          }
                          aria-label={t(
                            "agents.behaviour.analysis.fields.options",
                            { number },
                          )}
                          placeholder={t(
                            "agents.behaviour.analysis.fields.optionsPlaceholder",
                          )}
                          onChange={(event) =>
                            setField(index, { options: event.target.value })
                          }
                        />
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="self-end sm:self-center"
                        aria-label={t(
                          "agents.behaviour.analysis.fields.remove",
                          { number },
                        )}
                        onClick={() =>
                          update({
                            fields: draft.fields.filter((_, i) => i !== index),
                          })
                        }
                      >
                        <Icons.Trash aria-hidden />
                      </Button>
                    </li>
                  );
                })}
              </ol>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit"
              disabled={draft.fields.length >= ANALYSIS_FIELDS_MAX}
              onClick={() =>
                update({
                  fields: [
                    ...draft.fields,
                    { key: newFieldKey(), name: "", type: "text", options: "" },
                  ],
                })
              }
            >
              <Icons.Plus aria-hidden />
              {t("agents.behaviour.analysis.fields.add")}
            </Button>
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">
              {t("agents.behaviour.analysis.rules.legend")}
            </legend>
            <p className="text-muted-foreground text-xs">
              {t("agents.behaviour.analysis.rules.hint")}
            </p>
            {draft.rules.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("agents.behaviour.analysis.rules.empty")}
              </p>
            ) : (
              <ol className="flex flex-col gap-2">
                {draft.rules.map((rule, index) => {
                  const number = index + 1;
                  const choices = ruleValueChoices(rule.field, draft.fields);
                  const isInvalid =
                    error?.index === index &&
                    (error.error === "ruleField" ||
                      error.error === "ruleValue" ||
                      error.error === "ruleAction");
                  return (
                    <li
                      key={rule.id}
                      className={`flex flex-col gap-3 rounded-lg border p-3 ${isInvalid ? "border-destructive" : ""}`}
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <span className="text-sm">
                          {t("agents.behaviour.analysis.rules.when")}
                        </span>
                        <Select
                          items={ruleFieldItems}
                          value={rule.field}
                          disabled={!canEdit}
                          onValueChange={(field) => {
                            if (field) setRule(index, { field, equals: "" });
                          }}
                        >
                          <SelectTrigger
                            className="w-full sm:w-44"
                            aria-label={t(
                              "agents.behaviour.analysis.rules.field",
                              { number },
                            )}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent align="start">
                            {ruleFieldItems.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                <bdi>{item.label}</bdi>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <span className="text-sm">
                          {t("agents.behaviour.analysis.rules.equals")}
                        </span>
                        {choices ? (
                          <Select
                            items={choices.map((value) => ({
                              value,
                              label: valueLabel(rule.field, value),
                            }))}
                            value={rule.equals || null}
                            disabled={!canEdit}
                            onValueChange={(equals) => {
                              if (equals) setRule(index, { equals });
                            }}
                          >
                            <SelectTrigger
                              className="w-full sm:w-44"
                              aria-label={t(
                                "agents.behaviour.analysis.rules.value",
                                { number },
                              )}
                            >
                              <SelectValue
                                placeholder={t(
                                  "agents.behaviour.analysis.rules.pickValue",
                                )}
                              />
                            </SelectTrigger>
                            <SelectContent align="start">
                              {choices.map((value) => (
                                <SelectItem key={value} value={value}>
                                  <bdi>{valueLabel(rule.field, value)}</bdi>
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Input
                            dir="auto"
                            className="sm:w-56"
                            maxLength={ANALYSIS_RULE_VALUE_MAX}
                            value={rule.equals}
                            aria-label={t(
                              "agents.behaviour.analysis.rules.value",
                              { number },
                            )}
                            placeholder={t(
                              "agents.behaviour.analysis.rules.valuePlaceholder",
                            )}
                            onChange={(event) =>
                              setRule(index, { equals: event.target.value })
                            }
                          />
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="self-end sm:ms-auto sm:self-center"
                          aria-label={t(
                            "agents.behaviour.analysis.rules.remove",
                            { number },
                          )}
                          onClick={() =>
                            update({
                              rules: draft.rules.filter((_, i) => i !== index),
                            })
                          }
                        >
                          <Icons.Trash aria-hidden />
                        </Button>
                      </div>
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <span className="text-sm">
                          {t("agents.behaviour.analysis.rules.setPriority")}
                        </span>
                        <Select
                          items={[
                            {
                              value: "none",
                              label: t("agents.behaviour.analysis.rules.keep"),
                            },
                            ...ANALYSIS_PRIORITIES.map((priority) => ({
                              value: priority,
                              label: t(
                                `agents.behaviour.analysis.priority.${priority}`,
                              ),
                            })),
                          ]}
                          value={rule.priority}
                          disabled={!canEdit}
                          onValueChange={(priority) => {
                            if (priority) setRule(index, { priority });
                          }}
                        >
                          <SelectTrigger
                            className="w-full sm:w-44"
                            aria-label={t(
                              "agents.behaviour.analysis.rules.priority",
                              { number },
                            )}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent align="start">
                            <SelectItem value="none">
                              {t("agents.behaviour.analysis.rules.keep")}
                            </SelectItem>
                            {ANALYSIS_PRIORITIES.map((priority) => (
                              <SelectItem key={priority} value={priority}>
                                {t(
                                  `agents.behaviour.analysis.priority.${priority}`,
                                )}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <fieldset className="flex flex-col gap-2">
                        <legend className="mb-1 text-sm">
                          {t("agents.behaviour.analysis.rules.addLabels", {
                            max: ANALYSIS_RULE_LABELS_MAX,
                          })}
                        </legend>
                        {labels.length === 0 ? (
                          <p className="text-muted-foreground text-xs">
                            {t("agents.behaviour.analysis.rules.noLabels")}
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-x-4 gap-y-2">
                            {labels.map((item) => {
                              const id = `${ID}-rule-${rule.id}-label-${item.id}`;
                              const checked = rule.labelIds.includes(item.id);
                              return (
                                <div
                                  key={item.id}
                                  className="flex items-center gap-2"
                                >
                                  <Checkbox
                                    id={id}
                                    checked={checked}
                                    disabled={
                                      !checked &&
                                      existingLabelIds(
                                        rule.labelIds,
                                        knownLabelIds,
                                      ).length >= ANALYSIS_RULE_LABELS_MAX
                                    }
                                    onCheckedChange={(next) =>
                                      setRule(index, {
                                        labelIds: next
                                          ? [...rule.labelIds, item.id]
                                          : rule.labelIds.filter(
                                              (labelId) => labelId !== item.id,
                                            ),
                                      })
                                    }
                                  />
                                  <Label
                                    htmlFor={id}
                                    className="flex items-center gap-1.5 font-normal"
                                  >
                                    <span
                                      aria-hidden
                                      className={`size-2 rounded-full ${labelDotClass(item.color)}`}
                                    />
                                    <bdi>{item.name}</bdi>
                                  </Label>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </fieldset>
                    </li>
                  );
                })}
              </ol>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit"
              disabled={draft.rules.length >= ANALYSIS_RULES_MAX}
              onClick={() =>
                update({
                  rules: [
                    ...draft.rules,
                    {
                      id: nextRuleId.current++,
                      field: "sentiment",
                      equals: "negative",
                      priority: "high",
                      labelIds: [],
                    },
                  ],
                })
              }
            >
              <Icons.Plus aria-hidden />
              {t("agents.behaviour.analysis.rules.add")}
            </Button>
          </fieldset>
        </fieldset>
        {errorText ? (
          <FieldError id={`${ID}-error`}>{errorText}</FieldError>
        ) : (
          <FieldDescription id={`${ID}-hint`}>
            {t("agents.behaviour.analysis.hint")}
          </FieldDescription>
        )}
        <BehaviourSaveRow
          canEdit={canEdit}
          pending={mutation.isPending}
          error={mutation.error}
          saveLabel={t("agents.behaviour.analysis.save")}
        />
      </form>
    </BehaviourCard>
  );
}
