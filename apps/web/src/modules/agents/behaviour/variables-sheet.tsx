"use client";

import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { FieldError } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";

import { AppliesTag } from "~/modules/common/forms/applies-tag";
import { isolate } from "~/modules/common/records/format";

import {
  BUILTIN_PROMPT_VARIABLES,
  buildPromptVariablesPatch,
  toVariableRows,
  VARIABLE_KEY_MAX_LENGTH,
  VARIABLE_VALUE_MAX_LENGTH,
} from "./behaviour";
import { EditSheet } from "./edit-sheet";
import { useBehaviourErrorText } from "./use-behaviour-error-text";
import { useSaveBehaviour } from "./use-save-behaviour";

import type { VariableRowError } from "./behaviour";

const ID = "behaviour-variables";
const COLUMNS =
  "grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2rem] max-md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2.75rem] items-center gap-2";

/** `{name}` values filled into the instructions before each reply. */
export function VariablesSheet({
  open,
  onClose,
  orgId,
  agentId,
  saved,
  toAdd,
  returnTo,
}: {
  open: boolean;
  onClose: () => void;
  orgId: string;
  agentId: string;
  saved: Record<string, string> | null;
  /** Names the instructions use that have no value yet. */
  toAdd: readonly string[];
  returnTo: string;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useBehaviourErrorText();
  const [rows, setRows] = useState(() => {
    const known = toVariableRows(saved);
    return [
      ...known,
      ...toAdd
        .filter((name) => !known.some((row) => row.key === name))
        .map((key) => ({ key, value: "" })),
    ].map((row, id) => ({ ...row, id }));
  });
  const nextId = useRef(rows.length);
  const [rowErrors, setRowErrors] = useState<(VariableRowError | null)[]>([]);
  const mutation = useSaveBehaviour({ orgId, agentId });
  const result = buildPromptVariablesPatch(saved, rows);

  const update = (next: typeof rows) => {
    setRows(next);
    setRowErrors([]);
  };
  const setRow = (id: number, patch: { key?: string; value?: string }) =>
    update(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  return (
    <EditSheet
      open={open}
      onClose={onClose}
      title={t("agents.behaviour.variables.title")}
      description={t("agents.behaviour.variables.description", {
        example: isolate("{city}"),
      })}
      isDirty={!result.ok || result.patch !== null}
      isPending={mutation.isPending}
      error={mutation.error ? errorText(mutation.error) : null}
      returnTo={returnTo}
      focusFirst={toAdd[0] && `${ID}-value-${toVariableRows(saved).length}`}
      onSubmit={() => {
        if (!result.ok) setRowErrors(result.rowErrors);
        else if (!result.patch) onClose();
        else
          mutation.mutate(
            { promptVariables: result.patch },
            { onSuccess: onClose },
          );
      }}
    >
      <AppliesTag when="saved" />
      <div className="flex flex-col gap-2">
        <div
          aria-hidden
          className={`${COLUMNS} text-muted-foreground text-[0.8125rem] font-medium`}
        >
          <span>{t("agents.behaviour.variables.name")}</span>
          <span>{t("agents.behaviour.variables.value")}</span>
        </div>
        <ol className="flex flex-col gap-2">
          {BUILTIN_PROMPT_VARIABLES.map((name) => (
            <li key={name} className={`${COLUMNS} min-h-9`}>
              <bdi
                dir="ltr"
                translate="no"
                className="truncate px-3 rtl:text-end"
              >
                {name}
              </bdi>
              <span className="text-muted-foreground px-3">
                {t("agents.behaviour.variables.builtinValue")}
              </span>
            </li>
          ))}
          {rows.map((row, index) => {
            const number = index + 1;
            const rowError = rowErrors[index] ?? null;
            const errorId = `${ID}-${row.id}-error`;
            const isKeyError = rowError?.startsWith("key") ?? false;
            const isValueError = rowError === "valueMissing";
            return (
              <li key={row.id} className="flex flex-col gap-1">
                <div className={COLUMNS}>
                  <Input
                    dir="ltr"
                    maxLength={VARIABLE_KEY_MAX_LENGTH}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={row.key}
                    aria-label={t("agents.behaviour.variables.keyLabel", {
                      number,
                    })}
                    aria-invalid={isKeyError || undefined}
                    aria-describedby={isKeyError ? errorId : undefined}
                    onChange={(event) =>
                      setRow(row.id, { key: event.target.value })
                    }
                  />
                  <Input
                    dir="auto"
                    id={`${ID}-value-${row.id}`}
                    maxLength={VARIABLE_VALUE_MAX_LENGTH}
                    value={row.value}
                    aria-label={t("agents.behaviour.variables.valueLabel", {
                      number,
                    })}
                    aria-invalid={isValueError || undefined}
                    aria-describedby={isValueError ? errorId : undefined}
                    onChange={(event) =>
                      setRow(row.id, { value: event.target.value })
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="max-md:size-11"
                    aria-label={t("agents.behaviour.variables.remove", {
                      number,
                    })}
                    onClick={() =>
                      update(rows.filter((item) => item.id !== row.id))
                    }
                  >
                    <Icons.Trash aria-hidden />
                  </Button>
                </div>
                {rowError ? (
                  <FieldError id={errorId}>
                    {t(`agents.behaviour.variables.errors.${rowError}`)}
                  </FieldError>
                ) : null}
              </li>
            );
          })}
        </ol>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() =>
            update([...rows, { id: nextId.current++, key: "", value: "" }])
          }
        >
          <Icons.Plus aria-hidden />
          {t("agents.behaviour.variables.add")}
        </Button>
      </div>
    </EditSheet>
  );
}
