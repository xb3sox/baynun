"use client";

import { useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { FieldError } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Textarea } from "@workspace/ui-web/textarea";

import {
  BUILTIN_PROMPT_VARIABLES,
  INSTRUCTIONS_MAX_LENGTH,
  missingPromptVariables,
  toVariableRows,
} from "./behaviour";
import { BehaviourSection } from "./behaviour-section";
import { INSTRUCTIONS_ID } from "./use-behaviour-form";
import { useSheet } from "./use-sheet";
import { VariablesSheet } from "./variables-sheet";

const VARIABLES_ID = "behaviour-variables-menu";
/** Below this nobody needs to count. */
const COUNT_FROM = 8_000;

/** Who the agent is and how it replies; live once published. */
export function InstructionsSection({
  orgId,
  agentId,
  isWaiting,
  value,
  onChange,
  isEmpty,
  variables,
}: {
  orgId: string;
  agentId: string;
  isWaiting: boolean;
  value: string;
  onChange: (text: string) => void;
  isEmpty: boolean;
  variables: Record<string, string> | null;
}) {
  const { t } = useTranslation("dashboard");
  const field = useRef<HTMLTextAreaElement>(null);
  /** Where the cursor goes when the menu closes; null leaves it alone. */
  const cursor = useRef<number | null>(null);
  const sheet = useSheet<readonly string[]>();
  const rows = toVariableRows(variables);
  const missing = missingPromptVariables(value, rows);
  const names = [...BUILTIN_PROMPT_VARIABLES, ...rows.map((row) => row.key)];

  const insert = (name: string) => {
    const start = field.current?.selectionStart ?? value.length;
    const end = field.current?.selectionEnd ?? value.length;
    const text = `{${name}}`;
    if (value.length - (end - start) + text.length > INSTRUCTIONS_MAX_LENGTH) {
      return;
    }
    onChange(value.slice(0, start) + text + value.slice(end));
    cursor.current = start + text.length;
  };

  return (
    <BehaviourSection
      id={INSTRUCTIONS_ID}
      title={t("agents.behaviour.instructions.title")}
      description={t("agents.behaviour.instructions.hint")}
      applies="published"
      isWaiting={isWaiting}
      className="flex flex-col gap-3"
    >
      <Textarea
        ref={field}
        id={INSTRUCTIONS_ID}
        // Empty: the example follows the page, so its full stop stays at the end.
        dir={value ? "auto" : undefined}
        maxLength={INSTRUCTIONS_MAX_LENGTH}
        required
        value={value}
        placeholder={t("agents.behaviour.instructions.placeholder")}
        aria-labelledby={`${INSTRUCTIONS_ID}-title`}
        aria-invalid={isEmpty}
        aria-describedby={
          isEmpty ? `${INSTRUCTIONS_ID}-error` : `${INSTRUCTIONS_ID}-hint`
        }
        onChange={(event) => onChange(event.target.value)}
        className="max-h-130 min-h-54 text-start md:text-sm"
      />
      {isEmpty ? (
        <FieldError id={`${INSTRUCTIONS_ID}-error`}>
          {t("agents.settingsPage.instructionsEmpty")}
        </FieldError>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                id={VARIABLES_ID}
                type="button"
                variant="outline"
                size="sm"
              />
            }
          >
            {t("agents.behaviour.variables.insert")}
            <Icons.ChevronDown aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="max-h-80 w-auto max-w-80 min-w-52"
            finalFocus={() => {
              const place = cursor.current;
              cursor.current = null;
              if (place === null) return true;
              field.current?.setSelectionRange(place, place);
              return field.current;
            }}
          >
            {names.map((name) => (
              <DropdownMenuItem key={name} onClick={() => insert(name)}>
                <bdi dir="ltr" translate="no" className="truncate">
                  {`{${name}}`}
                </bdi>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => sheet.show([])}>
              {t("agents.behaviour.variables.manage")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {value.length >= COUNT_FROM ? (
          <span className="text-muted-foreground text-sm">
            {t("agents.behaviour.instructions.length", {
              used: value.length,
              max: INSTRUCTIONS_MAX_LENGTH,
            })}
          </span>
        ) : null}
      </div>
      {missing.length > 0 ? (
        <Alert>
          <Icons.TriangleAlert />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 flex-1 basis-60">
              {t("agents.behaviour.variables.missing")}{" "}
              {missing.map((name) => (
                <bdi
                  key={name}
                  dir="ltr"
                  translate="no"
                  className="text-foreground me-2 font-medium wrap-anywhere"
                >
                  {`{${name}}`}
                </bdi>
              ))}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => sheet.show(missing)}
            >
              {t("agents.behaviour.variables.addMissing")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {sheet.value ? (
        <VariablesSheet
          key={sheet.key}
          open={sheet.isOpen}
          onClose={sheet.hide}
          orgId={orgId}
          agentId={agentId}
          saved={variables}
          toAdd={sheet.value}
          returnTo={VARIABLES_ID}
        />
      ) : null}
    </BehaviourSection>
  );
}
