"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { ReplyChip } from "./follow-up-chips";
import { COLUMN, MIDDLE_GREETING, SCROLLBAR } from "./hosted-layout";

import type { HostedAgentPublic as HostedAgent } from "../lib/hosted-page";

/** Before the first message: a greeting and what people ask, by the composer. */
export function HostedEmpty({
  agent,
  greetingAs: Greeting = "h2",
  hasSuggestions,
  onPick,
}: {
  agent: HostedAgent;
  greetingAs?: "h2" | "h3";
  /** Not beside the form that asks for a person. */
  hasSuggestions: boolean;
  onPick: (text: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const prompts = [
    ...new Set(
      agent.suggestedPrompts?.map((prompt) => prompt.trim()).filter(Boolean),
    ),
  ];
  if (!prompts.length) prompts.push(t("agents.hostedSuggestedHelp"));

  return (
    <div
      className={cn(
        SCROLLBAR,
        MIDDLE_GREETING,
        "flex min-h-36 flex-1 flex-col overflow-y-auto [@media(max-height:32rem)]:min-h-28",
      )}
    >
      <div
        data-slot="hosted-empty"
        className={cn(
          COLUMN,
          "mt-auto flex flex-col gap-4 pt-4 pb-5 [@media(max-height:32rem)]:gap-2 [@media(max-height:32rem)]:py-2",
        )}
      >
        <div className="flex max-w-xl flex-col gap-1.5">
          <Greeting className="text-[1.375rem] leading-snug font-semibold text-balance sm:text-2xl">
            {t("agents.hostedGreeting")}
          </Greeting>
          {agent.description ? (
            <p
              dir="auto"
              className="text-muted-foreground line-clamp-2 text-sm [@media(max-height:32rem)]:hidden"
            >
              {agent.description}
            </p>
          ) : null}
        </div>
        {hasSuggestions ? (
          <div className="flex flex-wrap gap-2">
            {prompts.map((prompt) => (
              <ReplyChip
                key={prompt}
                data-slot="prompt-chip"
                className="wrap-anywhere"
                onClick={() => onPick(prompt)}
              >
                {prompt}
              </ReplyChip>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
