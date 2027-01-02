"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback, AvatarImage } from "@workspace/ui-web/avatar";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { BRAND_EDGE, businessName } from "../lib/hosted-page";
import { COLUMN } from "./hosted-layout";

import type { HostedAgentPublic as HostedAgent } from "../lib/hosted-page";

/** What fits a 360 px phone beside the tag and the full button. */
const PHONE_NAME_CHARS = 12;

const focusOnMount = (element: HTMLElement | null) => element?.focus();

/** The business, whether an AI or its team answers, and the way to start over. */
export function HostedHeader({
  agent,
  nameAs: Name = "h1",
  conversationId,
  isWithTeam,
  onStartOver,
}: {
  agent: HostedAgent;
  /** Inside another page the agent is not that page's title. */
  nameAs?: "h1" | "h2";
  conversationId: string | null;
  /** A teammate answers now, so the tag must not say an AI does. */
  isWithTeam: boolean;
  onStartOver: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const [isAsking, setIsAsking] = useState(false);
  const newRef = useRef<HTMLButtonElement>(null);
  // The conversation it asked about is gone, so the question is too.
  if (isAsking && !conversationId) setIsAsking(false);
  // On a phone a long name needs the room more than the button's second word.
  const business = businessName(agent);
  const isTight = agent.name.length > PHONE_NAME_CHARS;

  return (
    <header className="shrink-0 border-be">
      <div className={cn(COLUMN, "flex h-14 items-center gap-3")}>
        <HostedLogo src={agent.branding?.avatarUrl} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Name dir="auto" className="truncate text-base font-semibold">
              {agent.name}
            </Name>
            {/* AI disclosure is mandatory (BRAND §7.1.7). */}
            <span className="bg-secondary text-muted-foreground shrink-0 rounded-full px-2 py-0.5 text-xs font-medium">
              {t(isWithTeam ? "agents.hostedTeamChip" : "agents.hostedAiChip")}
            </span>
          </div>
          {business ? (
            <p className="text-muted-foreground truncate text-xs">
              <bdi>{business}</bdi>
            </p>
          ) : null}
        </div>
        {conversationId && !isAsking ? (
          <Button
            ref={newRef}
            type="button"
            variant="ghost"
            size="sm"
            className="-me-3 min-w-11 sm:min-w-0 pointer-coarse:min-h-11"
            aria-label={t("agents.hostedNew")}
            onClick={() => setIsAsking(true)}
          >
            <Icons.Plus aria-hidden />
            <span className={isTight ? "sm:hidden" : "min-[22.5rem]:hidden"}>
              {t("agents.hostedNewShort")}
            </span>
            <span
              className={isTight ? "max-sm:hidden" : "max-[22.4375rem]:hidden"}
            >
              {t("agents.hostedNew")}
            </span>
          </Button>
        ) : null}
      </div>
      {/* The device keeps the conversation: this is how the next person on
          a shared one starts without it. */}
      {conversationId && isAsking ? (
        <div
          role="group"
          aria-labelledby="hosted-restart-label"
          className={cn(
            COLUMN,
            "flex flex-wrap items-center gap-x-4 gap-y-2 pb-3",
          )}
        >
          <p
            id="hosted-restart-label"
            className="min-w-0 flex-1 basis-72 text-sm"
          >
            {t("agents.hostedNewConfirm")}
          </p>
          <div className="flex gap-2">
            <Button
              // The button that opened this is gone: focus moves here.
              ref={focusOnMount}
              type="button"
              className={cn(BRAND_EDGE, "pointer-coarse:min-h-11")}
              aria-describedby="hosted-restart-label"
              onClick={onStartOver}
            >
              {t("agents.hostedNewStart")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              // Its text ends where the message box does.
              className="sm:-me-3.5 pointer-coarse:min-h-11"
              onClick={() => {
                flushSync(() => setIsAsking(false));
                newRef.current?.focus();
              }}
            >
              {t("agents.hostedNewKeep")}
            </Button>
          </div>
        </div>
      ) : null}
    </header>
  );
}

/** The business's logo, or its brand colour behind a chat mark. */
function HostedLogo({ src }: { src: string | undefined }) {
  const mark = <Icons.MessageCircle className="size-4" />;
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg",
        !src && `bg-primary text-primary-foreground ${BRAND_EDGE}`,
      )}
    >
      {src ? (
        <Avatar className="size-full rounded-none after:hidden">
          <AvatarImage src={src} alt="" className="rounded-none" />
          <AvatarFallback className="bg-primary text-primary-foreground rounded-none">
            {mark}
          </AvatarFallback>
        </Avatar>
      ) : (
        mark
      )}
    </span>
  );
}
