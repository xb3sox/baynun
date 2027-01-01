"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { PARAM_TYPES } from "../lib/action-draft";

import type { ActionParamDraft } from "../lib/action-draft";

const MAX = 20;

/** The details the agent gets from the customer before it calls. */
export function ActionParams({
  params,
  onChange,
  error,
}: {
  params: ActionParamDraft[];
  onChange: (params: ActionParamDraft[]) => void;
  error: string | null;
}) {
  const { t } = useTranslation("dashboard");
  const update = (index: number, patch: Partial<ActionParamDraft>) =>
    onChange(
      params.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );

  return (
    <div className="flex flex-col gap-3">
      {params.length > 0 ? (
        <ul className="flex flex-col gap-5">
          {params.map((param, index) => {
            const number = index + 1;
            // A list of values is set through the API; the form keeps it.
            const types =
              param.saved?.param.type === "enum"
                ? [...PARAM_TYPES, "enum" as const]
                : PARAM_TYPES;
            const items = types.map((type) => ({
              value: type,
              label: t(`agents.actions.form.types.${type}`),
            }));
            return (
              <li
                // oxlint-disable-next-line no-array-index-key -- rows have no identity besides their position
                key={index}
                className="grid grid-cols-[minmax(0,1fr)_8rem_auto] items-end gap-2"
              >
                <Field className="gap-1">
                  <FieldLabel htmlFor={`action-param-${index}`}>
                    {t("agents.actions.form.paramKeyLabel")}
                  </FieldLabel>
                  <Input
                    id={`action-param-${index}`}
                    dir="ltr"
                    autoCapitalize="off"
                    spellCheck={false}
                    aria-label={t("agents.actions.form.paramKey", { number })}
                    aria-invalid={!!error}
                    placeholder="orderId"
                    value={param.key}
                    onChange={(event) =>
                      update(index, { key: event.target.value })
                    }
                  />
                </Field>
                <Field className="gap-1">
                  <FieldLabel htmlFor={`action-param-${index}-type`}>
                    {t("agents.actions.form.paramTypeLabel")}
                  </FieldLabel>
                  <Select
                    items={items}
                    value={param.type}
                    onValueChange={(next) => {
                      const type = types.find((item) => item === next);
                      if (type) update(index, { type });
                    }}
                  >
                    <SelectTrigger
                      id={`action-param-${index}-type`}
                      className="w-full"
                      aria-label={t("agents.actions.form.paramType", {
                        number,
                      })}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start">
                      {items.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground max-md:size-11 md:mb-0.5"
                  aria-label={t("agents.actions.form.removeParam", { number })}
                  onClick={() => onChange(params.filter((_, i) => i !== index))}
                >
                  <Icons.Trash aria-hidden />
                </Button>
                <Field className="col-span-2 col-start-1 gap-1">
                  <FieldLabel htmlFor={`action-param-${index}-description`}>
                    {t("agents.actions.form.paramDescriptionLabel")}
                  </FieldLabel>
                  <Input
                    id={`action-param-${index}-description`}
                    dir="auto"
                    maxLength={300}
                    aria-label={t("agents.actions.form.paramDescription", {
                      number,
                    })}
                    placeholder={t("agents.actions.form.paramExample")}
                    value={param.description}
                    onChange={(event) =>
                      update(index, { description: event.target.value })
                    }
                  />
                </Field>
              </li>
            );
          })}
        </ul>
      ) : null}
      {error ? <FieldError>{error}</FieldError> : null}
      {params.length < MAX ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() =>
            onChange([...params, { key: "", type: "string", description: "" }])
          }
        >
          <Icons.Plus aria-hidden />
          {t("agents.actions.form.addParam")}
        </Button>
      ) : null}
    </div>
  );
}
