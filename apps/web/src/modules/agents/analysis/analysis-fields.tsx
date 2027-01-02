"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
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
  ANALYSIS_ENUM_OPTION_MAX,
  ANALYSIS_ENUM_OPTIONS_MAX,
  ANALYSIS_FIELD_NAME_MAX,
  ANALYSIS_FIELD_TYPES,
  ANALYSIS_FIELDS_MAX,
  newFieldKey,
} from "./analysis";

import type { AnalysisFieldDraft } from "./analysis";

/** The person's own values to pick out of each conversation. */
export function AnalysisFields({
  id,
  fields,
  invalidIndex,
  fault,
  onChange,
}: {
  id: string;
  fields: readonly AnalysisFieldDraft[];
  invalidIndex: number | null;
  fault: React.ReactNode;
  onChange: (fields: AnalysisFieldDraft[]) => void;
}) {
  const { t } = useTranslation("dashboard");
  const types = ANALYSIS_FIELD_TYPES.map((type) => ({
    value: type,
    label: t(`agents.behaviour.analysis.types.${type}`),
  }));
  const setField = (index: number, patch: Partial<AnalysisFieldDraft>) =>
    onChange(
      fields.map((field, i) => (i === index ? { ...field, ...patch } : field)),
    );

  return (
    <fieldset
      className="flex min-w-0 flex-col gap-3"
      aria-describedby={`${id}-fields-hint`}
    >
      <legend className="text-sm font-medium">
        {t("agents.behaviour.analysis.details")}
      </legend>
      <FieldDescription id={`${id}-fields-hint`}>
        {t("agents.behaviour.analysis.fields.hint", {
          max: ANALYSIS_FIELDS_MAX,
        })}
      </FieldDescription>
      {fields.length > 0 ? (
        <ol className="flex flex-col gap-3">
          {fields.map((field, index) => {
            const number = index + 1;
            const isInvalid = invalidIndex === index || undefined;
            return (
              <li
                key={field.key}
                className="grid grid-cols-[1fr_auto] gap-2 sm:grid-cols-[1fr_9rem_auto]"
              >
                <Input
                  id={`${id}-field-${index}`}
                  dir="auto"
                  maxLength={ANALYSIS_FIELD_NAME_MAX}
                  value={field.name}
                  aria-invalid={isInvalid}
                  aria-describedby={isInvalid && `${id}-error`}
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
                  items={types}
                  value={field.type}
                  onValueChange={(type) => {
                    if (type) setField(index, { type });
                  }}
                >
                  <SelectTrigger
                    className="w-full max-sm:row-start-2"
                    aria-label={t("agents.behaviour.analysis.fields.type", {
                      number,
                    })}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="start">
                    {types.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground self-center max-md:size-11 max-sm:col-start-2 max-sm:row-start-1"
                  aria-label={t("agents.behaviour.analysis.fields.remove", {
                    number,
                  })}
                  onClick={() => onChange(fields.filter((_, i) => i !== index))}
                >
                  <Icons.Trash aria-hidden />
                </Button>
                {field.type === "enum" ? (
                  <Input
                    dir="auto"
                    maxLength={
                      (ANALYSIS_ENUM_OPTION_MAX + 2) * ANALYSIS_ENUM_OPTIONS_MAX
                    }
                    className="col-start-1 sm:col-span-2"
                    value={field.options}
                    aria-invalid={isInvalid}
                    aria-label={t("agents.behaviour.analysis.fields.options", {
                      number,
                    })}
                    placeholder={t(
                      "agents.behaviour.analysis.fields.optionsPlaceholder",
                    )}
                    onChange={(event) =>
                      setField(index, { options: event.target.value })
                    }
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {fault}
      {fields.length < ANALYSIS_FIELDS_MAX ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() =>
            onChange([
              ...fields,
              { key: newFieldKey(), name: "", type: "text", options: "" },
            ])
          }
        >
          <Icons.Plus aria-hidden />
          {t("agents.behaviour.analysis.fields.add")}
        </Button>
      ) : null}
    </fieldset>
  );
}
