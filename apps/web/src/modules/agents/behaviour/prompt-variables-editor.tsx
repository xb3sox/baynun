"use client";

import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { FieldError } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";

import { isolate } from "~/modules/common/records/format";

import {
  BUILTIN_PROMPT_VARIABLES,
  buildPromptVariablesPatch,
  missingPromptVariables,
  toVariableRows,
  VARIABLE_KEY_MAX_LENGTH,
  VARIABLE_VALUE_MAX_LENGTH,
} from "./behaviour";
import { BehaviourCard, BehaviourSaveRow } from "./behaviour-card";
import { useSaveBehaviour } from "./use-save-behaviour";

import type { VariableRowError } from "./behaviour";

const ID = "behaviour-variables";

/** `{name}` values filled into the instructions before each reply. */
export function PromptVariablesEditor({
  orgId,
  agentId,
  saved,
  instructions,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  saved: Record<string, string> | null;
  /** The draft instructions: the ones the next release publishes. */
  instructions: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const [rows, setRows] = useState(() =>
    toVariableRows(saved).map((row, id) => ({ ...row, id })),
  );
  const nextId = useRef(rows.length);
  const withId = (row: { key: string; value: string }) => ({
    ...row,
    id: nextId.current++,
  });
  const [rowErrors, setRowErrors] = useState<(VariableRowError | null)[]>([]);
  const mutation = useSaveBehaviour({
    orgId,
    agentId,
    savedTitle: t("agents.behaviour.variables.saved"),
  });
  const missing = missingPromptVariables(instructions, rows);

  const update = (next: typeof rows) => {
    setRows(next);
    setRowErrors([]);
  };
  const setRow = (id: number, patch: { key?: string; value?: string }) =>
    update(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  return (
    <BehaviourCard
      id={ID}
      title={t("agents.behaviour.variables.title")}
      description={t("agents.behaviour.variables.description", {
        example: isolate("{city}"),
      })}
    >
      <form
        noValidate
        aria-labelledby={`${ID}-title`}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (mutation.isPending) return;
          const result = buildPromptVariablesPatch(saved, rows);
          if (!result.ok) {
            setRowErrors(result.rowErrors);
            return;
          }
          if (result.patch) mutation.mutate({ promptVariables: result.patch });
        }}
      >
        <p className="text-muted-foreground text-sm">
          {BUILTIN_PROMPT_VARIABLES.map((key) => (
            <code key={key} dir="ltr" className="bg-muted me-1 rounded px-1">
              {`{${key}}`}
            </code>
          ))}
          {t("agents.behaviour.variables.builtin")}
        </p>

        {missing.length > 0 && (
          <Alert>
            <Icons.Info />
            <AlertDescription className="flex flex-col items-start gap-2">
              <span>{t("agents.behaviour.variables.missing")}</span>
              <span className="flex flex-wrap gap-1">
                {missing.map((key) => (
                  <code key={key} dir="ltr" className="bg-muted rounded px-1">
                    {`{${key}}`}
                  </code>
                ))}
              </span>
              {canEdit && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    update([
                      ...rows.filter((row) => row.key.trim() || row.value),
                      ...missing
                        .filter(
                          (key) => !rows.some((row) => row.key.trim() === key),
                        )
                        .map((key) => withId({ key, value: "" })),
                    ])
                  }
                >
                  <Icons.Plus aria-hidden />
                  {t("agents.behaviour.variables.addMissing")}
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}

        <fieldset disabled={!canEdit} className="flex flex-col gap-2">
          <legend className="sr-only">
            {t("agents.behaviour.variables.title")}
          </legend>
          {rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("agents.behaviour.variables.empty")}
            </p>
          ) : (
            <ol className="flex flex-col gap-3">
              {rows.map((row, index) => {
                const number = index + 1;
                const rowError = rowErrors[index] ?? null;
                const errorId = `${ID}-${row.id}-error`;
                const isKeyError = rowError?.startsWith("key") ?? false;
                return (
                  <li key={row.id} className="flex flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <Input
                        dir="ltr"
                        className="w-40 shrink-0 font-mono"
                        maxLength={VARIABLE_KEY_MAX_LENGTH}
                        autoComplete="off"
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
                        maxLength={VARIABLE_VALUE_MAX_LENGTH}
                        value={row.value}
                        aria-label={t("agents.behaviour.variables.valueLabel", {
                          number,
                        })}
                        aria-invalid={rowError === "valueMissing" || undefined}
                        aria-describedby={
                          rowError === "valueMissing" ? errorId : undefined
                        }
                        onChange={(event) =>
                          setRow(row.id, { value: event.target.value })
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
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
                    {rowError && (
                      <FieldError id={errorId}>
                        {t(`agents.behaviour.variables.errors.${rowError}`)}
                      </FieldError>
                    )}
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
            onClick={() => update([...rows, withId({ key: "", value: "" })])}
          >
            <Icons.Plus aria-hidden />
            {t("agents.behaviour.variables.add")}
          </Button>
        </fieldset>
        <BehaviourSaveRow
          canEdit={canEdit}
          pending={mutation.isPending}
          error={mutation.error}
          saveLabel={t("agents.behaviour.variables.save")}
        />
      </form>
    </BehaviourCard>
  );
}
