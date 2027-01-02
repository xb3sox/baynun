"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";

import { MAX_MESSAGE_CHARS, messageText } from "../lib/hosted-chat";
import { DEFAULT_BRAND, readBrandTheme } from "../lib/hosted-page";
import { ChatReplyAnnouncer, lastReply } from "./chat-reply-announcer";
import { useHostedChat } from "./hosted-chat-state";
import { HostedComposer } from "./hosted-composer";
import { HostedEmpty } from "./hosted-empty";
import { HostedHeader } from "./hosted-header";
import { chatHeight, COLUMN, MIDDLE } from "./hosted-layout";
import { HostedNotices } from "./hosted-notices";
import { HostedPersonPanel } from "./hosted-person-panel";
import { useHostedPersonRequest } from "./hosted-person-request";
import { HostedPreChatForm } from "./hosted-pre-chat-form";
import { HostedTranscript } from "./hosted-transcript";
import { useUnsentDraft } from "./hosted-unsent-draft";

import type { HostedAgentPublic as HostedAgent } from "../lib/hosted-page";

/** One visitor's chat with one agent, until they start over. */
export function HostedChatSession({
  agent,
  isRestart,
  isEmbedded,
  onStartOver,
}: {
  agent: HostedAgent;
  /** The visitor just started over: the composer takes the focus. */
  isRestart: boolean;
  /** Inside another page, which has its own title and height. */
  isEmbedded: boolean;
  onStartOver: (byVisitor: boolean) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const personRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState("");
  const [isPersonOpen, setIsPersonOpen] = useState(false);

  const chat = useHostedChat({ agent, onStartOver });
  const changeDraft = useUnsentDraft({
    session: chat.session,
    messages: chat.messages,
    isHistoryPending: chat.isHistoryPending,
    setDraft,
  });
  const request = useHostedPersonRequest({
    agentId: agent.id,
    chat,
    onAsked: () => {
      // The panel and its button go away: writing on is what comes next.
      setIsPersonOpen(false);
      composerRef.current?.focus({ preventScroll: true });
    },
  });
  const { shownMessages, handling, isLoading, isRestoring, needsPreChat } =
    chat;

  useEffect(() => {
    if (isRestart) composerRef.current?.focus();
  }, [isRestart]);

  const submit = (text: string, source: "composer" | "suggestion") => {
    const value = text.trim();
    // Keep an over-limit draft editable instead of sending it.
    if (
      !value ||
      isLoading ||
      request.isAsking ||
      value.length > MAX_MESSAGE_CHARS
    )
      return;
    // Buttons disappear or become disabled during a turn. Return focus
    // without scrolling the transcript, and clear only what was sent. A tap
    // on a suggestion does not open a phone's keyboard over the answer.
    const isTap =
      source === "suggestion" &&
      window.matchMedia?.("(pointer: coarse)").matches;
    if (!isTap) composerRef.current?.focus({ preventScroll: true });
    request.clearError();
    void chat.sendMessage({ text: value }, undefined, () => {
      // Anything typed while the message before it was checked stays.
      if (source === "composer")
        setDraft((draft) => (draft.trim() === value ? "" : draft));
    });
  };
  const pickSuggestion = (text: string) => submit(text, "suggestion");

  const canAskPerson =
    !isRestoring &&
    !needsPreChat &&
    !chat.isCountryBlocked &&
    handling === "ai";
  const isPersonPanel = canAskPerson && isPersonOpen;
  const brand = readBrandTheme(agent.branding?.primaryColor);
  const showPoweredBy = agent.branding?.showPoweredBy !== false;

  // The business's own words. As a reply in the thread they are said already.
  const closedReply = agent.businessHoursStatus?.outOfHoursMessage;
  const isClosedShown =
    chat.isClosed &&
    (handling === "ai" || handling === "waiting") &&
    messageText(shownMessages.findLast((m) => m.role === "assistant")) !==
      closedReply;

  // Show the server-rendered greeting immediately. The transcript waits for
  // its scroll position and only mounts when needed.
  const isEmpty =
    shownMessages.length === 0 && !isLoading && !isRestoring && !chat.error;

  return (
    <div
      className={cn(
        "bg-card flex w-full flex-col",
        !brand && DEFAULT_BRAND,
        // The form is taller than a phone: the page scrolls, not the chat.
        needsPreChat && !isEmbedded ? "min-h-dvh" : chatHeight(isEmbedded),
      )}
      style={brand}
    >
      <HostedHeader
        agent={agent}
        nameAs={isEmbedded ? "h2" : "h1"}
        conversationId={chat.conversationId}
        isWithTeam={handling === "human"}
        onStartOver={() => chat.startOver(true)}
      />

      <div
        data-slot="hosted-chat-body"
        className={cn(
          "flex min-h-0 w-full flex-1 flex-col",
          isEmpty && !needsPreChat && MIDDLE,
        )}
      >
        <p className="sr-only" aria-live="polite">
          {chat.staffAnnouncement}
        </p>
        <ChatReplyAnnouncer
          reply={lastReply(shownMessages)}
          isStreaming={isLoading}
          hasError={chat.status === "error"}
        />

        {needsPreChat ? (
          <HostedPreChatForm
            fields={chat.preChatFields}
            initial={chat.preChatDraft}
            serverErrors={chat.preChatErrors}
            privacyHref={`/${i18n.language}${pathsConfig.marketing.docs.article("privacy-and-data")}`}
            onSubmit={chat.submitPreChat}
          />
        ) : (
          <>
            {isEmpty ? (
              <HostedEmpty
                agent={agent}
                greetingAs={isEmbedded ? "h3" : "h2"}
                hasSuggestions={!isPersonPanel}
                onPick={pickSuggestion}
              />
            ) : (
              <HostedTranscript
                agentId={agent.id}
                chat={chat}
                isAskingPerson={request.isAsking}
                hasFollowUps={!isPersonPanel}
                closedMessage={closedReply}
                onPick={pickSuggestion}
                onRetry={() => {
                  composerRef.current?.focus({ preventScroll: true });
                  void chat.regenerate();
                }}
              />
            )}

            <div className={cn(COLUMN, "flex shrink-0 flex-col gap-3 pt-1")}>
              <HostedNotices
                handling={handling}
                closedMessage={isClosedShown ? closedReply : undefined}
              />
              {isPersonPanel ? (
                <HostedPersonPanel
                  request={request}
                  isBusy={isLoading}
                  onClose={() => {
                    flushSync(() => setIsPersonOpen(false));
                    request.clearError();
                    personRef.current?.focus();
                  }}
                />
              ) : null}
              <HostedComposer
                ref={composerRef}
                text={draft}
                isBusy={isLoading || request.isAsking}
                hasEnded={handling === "resolved"}
                onTextChange={changeDraft}
                onSend={() => submit(draft, "composer")}
              />
            </div>
          </>
        )}

        <div
          className={cn(COLUMN, "flex min-h-11 shrink-0 items-center gap-3")}
        >
          {/* The open panel says it already, and has its own way back. */}
          {canAskPerson && !isPersonOpen ? (
            <Button
              ref={personRef}
              type="button"
              variant="ghost"
              size="sm"
              className="-ms-3 focus-visible:-outline-offset-2 pointer-coarse:min-h-11"
              onClick={() => setIsPersonOpen(true)}
            >
              <Icons.Headset aria-hidden />
              {t("agents.talkToHuman")}
            </Button>
          ) : null}
          {showPoweredBy ? (
            <p className="text-muted-foreground ms-auto flex items-center gap-1 text-xs">
              <Icons.Logo aria-hidden className="size-3 shrink-0" />
              {t("agents.poweredByBaynun")}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
