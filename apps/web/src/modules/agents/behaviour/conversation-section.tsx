"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { FieldError } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";

import { FOLLOW_UPS_MAX } from "../lib/hosted-chat";
import { STARTER_PROMPT_MAX_LENGTH, STARTER_PROMPTS_MAX } from "./behaviour";
import { BehaviourSection, BehaviourSwitch } from "./behaviour-section";

import type { PromptRow } from "./use-behaviour-form";

const ID = "behaviour-conversation";
const PROMPTS_ID = "behaviour-prompts";

/** What the agent offers and asks while it talks. */
export function ConversationSection({
  orgId,
  agentId,
  prompts,
  promptsError,
  onPromptsChange,
  newPrompt,
  followUps,
  clarify,
}: {
  orgId: string;
  agentId: string;
  prompts: readonly PromptRow[];
  promptsError: "tooMany" | "tooLong" | null;
  onPromptsChange: (rows: readonly PromptRow[]) => void;
  newPrompt: () => PromptRow;
  followUps: boolean;
  clarify: boolean;
}) {
  const { t } = useTranslation("dashboard");

  return (
    <BehaviourSection
      id={ID}
      title={t("agents.behaviour.conversation.title")}
      applies="saved"
    >
      <fieldset
        aria-describedby={
          promptsError ? `${PROMPTS_ID}-error` : `${PROMPTS_ID}-hint`
        }
        className="flex min-w-0 flex-col gap-2 border-b pb-4"
      >
        <legend className="text-sm font-medium">
          {t("agents.behaviour.prompts.title")}
        </legend>
        <p id={`${PROMPTS_ID}-hint`} className="text-muted-foreground text-sm">
          {t("agents.behaviour.prompts.description")}
        </p>
        {prompts.length > 0 ? (
          <ol className="flex flex-col gap-2 pt-1">
            {prompts.map((row, index) => {
              const number = index + 1;
              return (
                <li key={row.id} className="flex items-center gap-2">
                  <Input
                    // Empty: the example follows the page, so its full stop stays at the end.
                    dir={row.text ? "auto" : undefined}
                    maxLength={STARTER_PROMPT_MAX_LENGTH}
                    value={row.text}
                    aria-label={t("agents.behaviour.prompts.label", { number })}
                    placeholder={t("agents.behaviour.prompts.placeholder")}
                    onChange={(event) =>
                      onPromptsChange(
                        prompts.map((item) =>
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
                    className="text-muted-foreground max-md:size-11"
                    aria-label={t("agents.behaviour.prompts.remove", {
                      number,
                    })}
                    onClick={() =>
                      onPromptsChange(
                        prompts.filter((item) => item.id !== row.id),
                      )
                    }
                  >
                    <Icons.Trash aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ol>
        ) : null}
        {promptsError ? (
          <FieldError id={`${PROMPTS_ID}-error`}>
            {t(`agents.behaviour.prompts.${promptsError}`, {
              max: STARTER_PROMPTS_MAX,
              length: STARTER_PROMPT_MAX_LENGTH,
            })}
          </FieldError>
        ) : null}
        {prompts.length < STARTER_PROMPTS_MAX ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1 w-fit"
            onClick={() => onPromptsChange([...prompts, newPrompt()])}
          >
            <Icons.Plus aria-hidden />
            {t("agents.behaviour.prompts.add")}
          </Button>
        ) : null}
      </fieldset>
      <BehaviourSwitch
        id="behaviour-follow-ups-on"
        orgId={orgId}
        agentId={agentId}
        label={t("agents.behaviour.followUps.enable")}
        hint={t("agents.behaviour.followUps.enableHint", {
          max: FOLLOW_UPS_MAX,
        })}
        saved={followUps}
        toPatch={(followUpSuggestions) => ({ followUpSuggestions })}
      />
      <BehaviourSwitch
        id="behaviour-clarify-on"
        orgId={orgId}
        agentId={agentId}
        label={t("agents.behaviour.clarify.enable")}
        hint={t("agents.behaviour.clarify.enableHint")}
        saved={clarify}
        toPatch={(clarifyingQuestions) => ({ clarifyingQuestions })}
      />
    </BehaviourSection>
  );
}
