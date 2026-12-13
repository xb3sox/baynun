"use client";

import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { FieldDescription, FieldError } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";

import {
  buildStarterPromptsPatch,
  STARTER_PROMPT_MAX_LENGTH,
  STARTER_PROMPTS_MAX,
} from "./behaviour";
import { BehaviourCard, BehaviourSaveRow } from "./behaviour-card";
import { useSaveBehaviour } from "./use-save-behaviour";

const ID = "behaviour-prompts";

/** Starter questions shown before the first message (widget, hosted, Test). */
export function StarterPromptsEditor({
  orgId,
  agentId,
  saved,
  canEdit,
}: {
  orgId: string;
  agentId: string;
  saved: string[];
  canEdit: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const nextId = useRef(saved.length);
  const [rows, setRows] = useState(() =>
    saved.map((text, id) => ({ id, text })),
  );
  const [error, setError] = useState<"tooMany" | "tooLong" | null>(null);
  const mutation = useSaveBehaviour({
    orgId,
    agentId,
    savedTitle: t("agents.behaviour.prompts.saved"),
  });

  const update = (next: typeof rows) => {
    setRows(next);
    setError(null);
  };

  return (
    <BehaviourCard
      id={ID}
      title={t("agents.behaviour.prompts.title")}
      description={t("agents.behaviour.prompts.description", {
        max: STARTER_PROMPTS_MAX,
      })}
    >
      <form
        noValidate
        aria-labelledby={`${ID}-title`}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (mutation.isPending) return;
          const result = buildStarterPromptsPatch(
            saved,
            rows.map((row) => row.text),
          );
          if (!result.ok) {
            setError(result.error);
            return;
          }
          if (result.patch) mutation.mutate({ suggestedPrompts: result.patch });
        }}
      >
        <fieldset
          disabled={!canEdit}
          aria-describedby={error ? `${ID}-error` : `${ID}-hint`}
          className="flex flex-col gap-2"
        >
          {rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("agents.behaviour.prompts.empty")}
            </p>
          ) : (
            <ol className="flex flex-col gap-2">
              {rows.map((row, index) => {
                const number = index + 1;
                return (
                  <li key={row.id} className="flex items-center gap-2">
                    <Input
                      dir="auto"
                      maxLength={STARTER_PROMPT_MAX_LENGTH}
                      value={row.text}
                      aria-label={t("agents.behaviour.prompts.label", {
                        number,
                      })}
                      placeholder={t("agents.behaviour.prompts.placeholder")}
                      onChange={(event) =>
                        update(
                          rows.map((item) =>
                            item.id === row.id
                              ? { ...item, text: event.target.value }
                              : item,
                          ),
                        )
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("agents.behaviour.prompts.remove", {
                        number,
                      })}
                      onClick={() =>
                        update(rows.filter((item) => item.id !== row.id))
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
            disabled={rows.length >= STARTER_PROMPTS_MAX}
            onClick={() =>
              update([...rows, { id: nextId.current++, text: "" }])
            }
          >
            <Icons.Plus aria-hidden />
            {t("agents.behaviour.prompts.add")}
          </Button>
        </fieldset>
        {error ? (
          <FieldError id={`${ID}-error`}>
            {t(`agents.behaviour.prompts.${error}`, {
              max: STARTER_PROMPTS_MAX,
              length: STARTER_PROMPT_MAX_LENGTH,
            })}
          </FieldError>
        ) : (
          <FieldDescription id={`${ID}-hint`}>
            {t("agents.behaviour.prompts.hint")}
          </FieldDescription>
        )}
        <BehaviourSaveRow
          canEdit={canEdit}
          pending={mutation.isPending}
          error={mutation.error}
          saveLabel={t("agents.behaviour.prompts.save")}
        />
      </form>
    </BehaviourCard>
  );
}
