"use client";

import { useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { ComboboxSelect } from "@workspace/ui-web/combobox";
import { FieldDescription } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import {
  ANALYSIS_PRIORITIES,
  ANALYSIS_RULE_LABELS_MAX,
  ANALYSIS_RULE_VALUE_MAX,
  ANALYSIS_RULES_MAX,
  BUILTIN_RULE_FIELDS,
  existingLabelIds,
  ruleValueChoices,
} from "./analysis";
import { useAnalysisNames } from "./use-analysis-names";

import type { AnalysisFieldDraft, AnalysisRuleDraft } from "./analysis";

export interface RuleLabel {
  readonly id: string;
  readonly name: string;
}

interface RowProps {
  readonly id: string;
  readonly fields: readonly AnalysisFieldDraft[];
  readonly labels: readonly RuleLabel[] | undefined;
}

/** "When the sentiment is negative, set the priority to high." */
export function AnalysisRules({
  rules,
  invalidIndex,
  fault,
  onChange,
  ...row
}: RowProps & {
  readonly rules: readonly AnalysisRuleDraft[];
  readonly invalidIndex: number | null;
  readonly fault: React.ReactNode;
  readonly onChange: (rules: AnalysisRuleDraft[]) => void;
}) {
  const { t } = useTranslation("dashboard");
  const nextId = useRef(rules.length);

  return (
    <fieldset
      className="flex min-w-0 flex-col gap-3"
      aria-describedby={`${row.id}-rules-hint`}
    >
      <legend className="text-sm font-medium">
        {t("agents.behaviour.analysis.rulesRow")}
      </legend>
      <FieldDescription id={`${row.id}-rules-hint`}>
        {t("agents.behaviour.analysis.hint")}
      </FieldDescription>
      {rules.length > 0 ? (
        <ol className="flex flex-col divide-y">
          {rules.map((rule, index) => (
            <RuleRow
              key={rule.id}
              {...row}
              rule={rule}
              index={index}
              isInvalid={invalidIndex === index}
              onChange={(patch) =>
                onChange(
                  rules.map((item, i) =>
                    i === index ? { ...item, ...patch } : item,
                  ),
                )
              }
              onRemove={() => onChange(rules.filter((_, i) => i !== index))}
            />
          ))}
        </ol>
      ) : null}
      {fault}
      {rules.length < ANALYSIS_RULES_MAX ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() =>
            onChange([
              ...rules,
              {
                id: nextId.current++,
                field: "sentiment",
                equals: "negative",
                priority: "high",
                labelIds: [],
              },
            ])
          }
        >
          <Icons.Plus aria-hidden />
          {t("agents.behaviour.analysis.rules.add")}
        </Button>
      ) : null}
    </fieldset>
  );
}

const LINE =
  "grid items-center gap-2 text-sm sm:grid-cols-[6.5rem_1fr_auto_1fr]";

function RuleRow({
  id,
  rule,
  index,
  fields,
  labels,
  isInvalid,
  onChange,
  onRemove,
}: RowProps & {
  readonly rule: AnalysisRuleDraft;
  readonly index: number;
  readonly isInvalid: boolean;
  readonly onChange: (patch: Partial<AnalysisRuleDraft>) => void;
  readonly onRemove: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const { fieldName, valueName } = useAnalysisNames(fields);
  const number = index + 1;
  const choices = ruleValueChoices(rule.field, fields);
  const known = labels ? new Set(labels.map((label) => label.id)) : null;
  const picked = existingLabelIds(rule.labelIds, known);
  const describedBy = isInvalid ? `${id}-error` : undefined;

  return (
    <li className="grid grid-cols-[1fr_auto] items-start gap-2 py-4 first:pt-0">
      <div className="flex min-w-0 flex-col gap-2">
        <div className={LINE}>
          <span>{t("agents.behaviour.analysis.rules.when")}</span>
          <Choice
            id={`${id}-rule-${index}`}
            label={t("agents.behaviour.analysis.rules.field", { number })}
            items={[
              ...BUILTIN_RULE_FIELDS,
              ...fields.map((field) => field.key),
            ].map((value) => ({ value, label: fieldName(value) }))}
            value={rule.field}
            isInvalid={isInvalid}
            describedBy={describedBy}
            onChange={(field) => onChange({ field, equals: "" })}
          />
          <span>{t("agents.behaviour.analysis.rules.equals")}</span>
          {choices ? (
            <Choice
              label={t("agents.behaviour.analysis.rules.value", { number })}
              placeholder={t("agents.behaviour.analysis.rules.pickValue")}
              items={choices.map((value) => ({
                value,
                label: valueName(rule.field, value),
              }))}
              value={rule.equals}
              isInvalid={isInvalid}
              describedBy={describedBy}
              onChange={(equals) => onChange({ equals })}
            />
          ) : (
            <Input
              dir="auto"
              maxLength={ANALYSIS_RULE_VALUE_MAX}
              value={rule.equals}
              aria-invalid={isInvalid || undefined}
              aria-describedby={describedBy}
              aria-label={t("agents.behaviour.analysis.rules.value", {
                number,
              })}
              placeholder={t(
                "agents.behaviour.analysis.rules.valuePlaceholder",
              )}
              onChange={(event) => onChange({ equals: event.target.value })}
            />
          )}
        </div>
        <div className="grid items-center gap-2 text-sm sm:grid-cols-[6.5rem_1fr]">
          <span>{t("agents.behaviour.analysis.rules.setPriority")}</span>
          <Choice
            label={t("agents.behaviour.analysis.rules.priority", { number })}
            items={(["none", ...ANALYSIS_PRIORITIES] as const).map((value) => ({
              value,
              label:
                value === "none"
                  ? t("agents.behaviour.analysis.rules.keep")
                  : t(`agents.behaviour.analysis.priority.${value}`),
            }))}
            value={rule.priority}
            onChange={(priority) => onChange({ priority })}
          />
          {/* Without labels there is nothing to pick. */}
          {labels?.length ? (
            <>
              <span>{t("agents.behaviour.analysis.rules.labels")}</span>
              <ComboboxSelect
                multiple
                label={t("agents.behaviour.analysis.rules.labelsOf", {
                  number,
                })}
                options={labels.map((label) => ({
                  value: label.id,
                  label: label.name,
                }))}
                value={picked}
                onChange={(labelIds) => {
                  if (labelIds.length <= ANALYSIS_RULE_LABELS_MAX) {
                    onChange({ labelIds });
                  }
                }}
                placeholder={t("agents.behaviour.analysis.rules.addLabels", {
                  max: ANALYSIS_RULE_LABELS_MAX,
                })}
                searchLabel={t("agents.behaviour.analysis.rules.searchLabels")}
                emptyText={t("common:ui.noMatches")}
              />
            </>
          ) : null}
        </div>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground mt-0.5 max-md:size-11"
        aria-label={t("agents.behaviour.analysis.rules.remove", { number })}
        onClick={onRemove}
      >
        <Icons.Trash aria-hidden />
      </Button>
    </li>
  );
}

function Choice<Value extends string>({
  id,
  label,
  placeholder,
  items,
  value,
  isInvalid,
  describedBy,
  onChange,
}: {
  readonly id?: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly items: readonly { value: Value; label: string }[];
  /** Empty: nothing is picked yet. */
  readonly value: Value | "";
  readonly isInvalid?: boolean;
  readonly describedBy?: string;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <Select
      items={items}
      value={value || null}
      onValueChange={(next) => {
        const item = items.find((option) => option.value === next);
        if (item) onChange(item.value);
      }}
    >
      <SelectTrigger
        id={id}
        className="w-full min-w-0"
        aria-label={label}
        aria-invalid={isInvalid || undefined}
        aria-describedby={describedBy}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent align="start">
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <bdi>{item.label}</bdi>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
