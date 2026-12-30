"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";

import {
  EMPTY_CONDITION,
  FIELD_OPS,
  isSameFilter,
  MAX_CONDITIONS,
  needsValue,
  toConditionRow,
  toConditions,
} from "../lib/state";
import { FilterSelect } from "./filter-select";

import type { ConditionRow, FieldCondition } from "../lib/state";
import type { ContactFieldDef } from "../lib/types";

const BUILT_IN_FIELDS = ["name", "email", "phone"] as const;

/** The name of a contact field, built in or the workspace's own. */
export function useFieldLabel(fields: readonly ContactFieldDef[]) {
  const { t } = useTranslation("dashboard");
  return (key: string) => {
    const builtIn = BUILT_IN_FIELDS.find((name) => name === key);
    if (builtIn) return t(`contacts.filters.builtIn.${builtIn}`);
    // A field deleted since keeps its key, so its rule can still be removed.
    return fields.find((field) => field.key === key)?.label ?? key;
  };
}

/**
 * Conditions on a contact's own details, at the end of the Filter menu. A row
 * filters the list once it is complete; an unfinished one is forgotten when
 * the menu closes.
 */
export function FieldConditions({
  fields,
  value,
  onChange,
}: {
  fields: readonly ContactFieldDef[];
  value: readonly FieldCondition[];
  onChange: (
    conditions: FieldCondition[],
    options: { isTyping: boolean },
  ) => void;
}) {
  const { t } = useTranslation("dashboard");
  const labelOf = useFieldLabel(fields);
  const [rows, setRows] = useState(() => value.map(toConditionRow));
  // "Clear all" from outside: start again from what really filters.
  if (!isSameFilter({ fields: toConditions(rows) }, { fields: [...value] })) {
    setRows(value.map(toConditionRow));
  }

  const update = (next: ConditionRow[], isTyping = false) => {
    setRows(next);
    onChange(toConditions(next), { isTyping });
  };
  const patch = (
    index: number,
    change: Partial<ConditionRow>,
    isTyping = false,
  ) =>
    update(
      rows.map((row, at) => (at === index ? { ...row, ...change } : row)),
      isTyping,
    );
  const items = [...BUILT_IN_FIELDS, ...fields.map(({ key }) => key)].map(
    (key) => ({ value: key, label: labelOf(key) }),
  );

  return (
    <div role="group" aria-labelledby="contacts-conditions">
      <div
        id="contacts-conditions"
        className="text-muted-foreground mb-1 text-xs font-medium"
      >
        {t("contacts.filters.details")}
      </div>
      <div className="flex flex-col gap-3">
        {rows.length > 1 ? (
          <p className="text-muted-foreground text-xs">
            {t("contacts.filters.detailsHint")}
          </p>
        ) : null}
        {rows.map((row, index) => {
          const suffix = index === 0 ? "" : `-${index + 1}`;
          const field = fields.find(({ key }) => key === row.key);
          return (
            <div key={index} className="grid grid-cols-2 gap-2">
              <div className="col-span-2 flex gap-2">
                <FilterSelect
                  id={`contacts-field${suffix}`}
                  label={t("contacts.filters.field")}
                  isLabelHidden
                  placeholder={t("contacts.filters.field")}
                  className="flex-1"
                  value={row.key}
                  onChange={(key) => patch(index, { key, value: "" })}
                  items={
                    row.key && !items.some(({ value }) => value === row.key)
                      ? [...items, { value: row.key, label: row.key }]
                      : items
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`${t("contacts.filters.removeCondition")} ${index + 1}`}
                  onClick={() => update(rows.filter((_, at) => at !== index))}
                >
                  <Icons.X aria-hidden />
                </Button>
              </div>
              {row.key ? (
                <>
                  <FilterSelect
                    id={`contacts-field-op${suffix}`}
                    label={t("contacts.filters.operator")}
                    isLabelHidden
                    className={needsValue(row.op) ? "w-full" : "col-span-2"}
                    value={row.op}
                    onChange={(next) =>
                      patch(index, {
                        op: FIELD_OPS.find((op) => op === next) ?? "eq",
                      })
                    }
                    items={FIELD_OPS.map((op) => ({
                      value: op,
                      label: t(`contacts.filters.ops.${op}`),
                    }))}
                  />
                  {!needsValue(row.op) ? null : field?.type === "select" &&
                    row.op === "eq" ? (
                    <FilterSelect
                      id={`contacts-field-value${suffix}`}
                      label={t("contacts.filters.value")}
                      isLabelHidden
                      placeholder={t("contacts.filters.value")}
                      className="w-full"
                      value={row.value || undefined}
                      onChange={(next) => patch(index, { value: next ?? "" })}
                      items={field.options.map((option) => ({
                        value: option,
                        label: option,
                      }))}
                    />
                  ) : (
                    <Input
                      id={`contacts-field-value${suffix}`}
                      aria-label={t("contacts.filters.value")}
                      placeholder={t("contacts.filters.value")}
                      type={
                        field?.type === "date" && row.op === "eq"
                          ? "date"
                          : "text"
                      }
                      inputMode={
                        field?.type === "number" ? "decimal" : undefined
                      }
                      dir="auto"
                      value={row.value}
                      maxLength={500}
                      onChange={(event) =>
                        patch(index, { value: event.target.value }, true)
                      }
                    />
                  )}
                </>
              ) : null}
            </div>
          );
        })}
        {rows.length < MAX_CONDITIONS ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ms-3 self-start"
            onClick={() => setRows([...rows, EMPTY_CONDITION])}
          >
            <Icons.Plus aria-hidden />
            {t("contacts.filters.addCondition")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
