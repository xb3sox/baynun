"use client";

import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Bubble, BubbleContent } from "@workspace/ui-web/bubble";
import { Message, MessageContent } from "@workspace/ui-web/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
  useMessageScrollerScrollable,
} from "@workspace/ui-web/message-scroller";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { TypingDots } from "@workspace/ui-web/typing-dots";

import { FollowUpChips } from "./follow-up-chips";
import { HostedHelpful } from "./hosted-helpful";
import { COLUMN, SCROLLBAR } from "./hosted-layout";
import { HostedMessage } from "./hosted-message";
import { HostedSendError } from "./hosted-notices";
import { HostedRating } from "./hosted-rating";
import { HostedSources } from "./hosted-sources";
import { InteractiveChoices } from "./interactive-choices";

import type { HostedChat } from "./hosted-chat-state";
import type { UIMessage } from "ai";

/** The scroller clips each row: keep room for focus rings at its edges. */
const ROW = "-mx-4 px-4 sm:-mx-6 sm:px-6";

export const messageText = (message: UIMessage | undefined) =>
  (message?.parts ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");

/** The conversation, and what the visitor can do with its newest answer. */
export function HostedTranscript({
  agentId,
  chat,
  isAskingPerson,
  hasFollowUps,
  closedMessage,
  onPick,
  onRetry,
}: {
  agentId: string;
  chat: HostedChat;
  /** The request for a person is on its way: nobody is writing an answer. */
  isAskingPerson: boolean;
  /** Not beside the form that asks for a person. */
  hasFollowUps: boolean;
  /** What a closed business answers with; nothing to rate in it. */
  closedMessage: string | undefined;
  onPick: (text: string) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const [selectedSource, setSelectedSource] = useState<string | null>(null);
  const { shownMessages, handling, isLoading, conversationId } = chat;
  // The answer's formatter loads while the visitor waits for the first word.
  useEffect(() => void import("./chat-message"), []);
  const last = shownMessages.at(-1);
  const lastText = messageText(last);

  const lastAsked = shownMessages.findLast((m) => m.role === "user");
  const isWaitingForHistory = chat.isRestoring && !last;

  const isWriting =
    isLoading &&
    handling === "ai" &&
    !isAskingPerson &&
    (last?.role === "user" || !lastText);
  const choices =
    !isLoading && chat.quickReplies?.messageId === last?.id
      ? chat.quickReplies
      : null;
  // Only under the answer they follow, while the AI answers and no turn runs.
  const followUps =
    hasFollowUps &&
    !isLoading &&
    handling === "ai" &&
    chat.followUps?.messageId === last?.id
      ? (chat.followUps?.suggestions ?? [])
      : [];
  // An answer that asks something back, or only says the business is closed,
  // is not one to rate.
  const canVote =
    !isLoading &&
    handling === "ai" &&
    !!last &&
    chat.answerId === last.id &&
    !choices &&
    lastText !== closedMessage;

  return (
    // The scroller counts the loading shapes as messages: a new one for the
    // stored conversation, or it would treat that as new and pin its last
    // question to the top.
    <MessageScrollerProvider
      key={isWaitingForHistory ? "loading" : "messages"}
      autoScroll
    >
      <ShowEnding hasEnded={handling === "resolved"} />
      <MessageScroller className="@container min-h-36 flex-1">
        <MessageScrollerViewport
          role="region"
          aria-label={t("agents.hostedTranscript")}
          // In a narrow frame, room kept for a scrollbar on both sides would
          // push the bubbles in from the edges of the message box.
          className={cn(SCROLLBAR, "@max-3xl:[scrollbar-gutter:auto]")}
        >
          <MessageScrollerContent className={cn(COLUMN, "gap-4 py-4")}>
            {isWaitingForHistory ? <RestoringSkeleton /> : null}
            {shownMessages.map((message, index) => {
              const isUser = message.role === "user";
              const isHuman = chat.humanIds.has(message.id);
              const text = messageText(message);
              // An answer before its first word: the dots stand for it.
              if (!isUser && !text) return null;
              const sources = isUser
                ? []
                : (chat.sourcesById.get(message.id) ?? []);

              return (
                <MessageScrollerItem
                  key={message.id}
                  messageId={message.id}
                  // Only the newest question: the scroller would go back to
                  // an older one it has not stood at yet.
                  scrollAnchor={message === lastAsked}
                  className={ROW}
                >
                  <Message align={isUser ? "end" : "start"}>
                    <MessageContent className="gap-1.5">
                      {isHuman ? (
                        <span
                          className={cn(
                            "text-muted-foreground text-xs font-medium",
                            // Once for several in a row; a screen reader
                            // still hears it on each.
                            chat.humanIds.has(
                              shownMessages[index - 1]?.id ?? "",
                            ) && "sr-only",
                          )}
                        >
                          {t("agents.hostedTeamMember")}
                        </span>
                      ) : null}
                      <HostedMessage
                        text={text}
                        isUser={isUser}
                        isHuman={isHuman}
                      />
                      {sources.length > 0 ? (
                        <HostedSources
                          sources={sources}
                          selectedId={selectedSource}
                          onSelect={setSelectedSource}
                        />
                      ) : null}
                      {canVote && conversationId && message === last ? (
                        <HostedHelpful
                          agentId={agentId}
                          conversationId={conversationId}
                          messageId={message.id}
                          getToken={() =>
                            chat.session.get()?.token ?? chat.visitorToken ?? ""
                          }
                        />
                      ) : null}
                    </MessageContent>
                  </Message>
                </MessageScrollerItem>
              );
            })}
            {isWriting ? (
              <MessageScrollerItem messageId="typing" className={ROW}>
                <Message>
                  <Bubble variant="secondary">
                    <BubbleContent>
                      <TypingDots label={t("agents.hostedTyping")} />
                    </BubbleContent>
                  </Bubble>
                </Message>
              </MessageScrollerItem>
            ) : null}
            {chat.error ? (
              <MessageScrollerItem messageId="error" className={ROW}>
                <HostedSendError
                  isCountryBlocked={chat.isCountryBlocked}
                  onRetry={onRetry}
                />
              </MessageScrollerItem>
            ) : null}
            {choices ? (
              <InteractiveChoices
                label={t("agents.hostedQuickReplies")}
                viewLabel={t("agents.hostedChoiceView")}
                buttons={choices.buttons}
                interactive={choices.interactive}
                onPick={onPick}
              />
            ) : null}
            <FollowUpChips
              label={t("agents.hostedFollowUps")}
              suggestions={followUps}
              onPick={onPick}
            />
            {handling === "resolved" && conversationId ? (
              <HostedRating
                agentId={agentId}
                conversationId={conversationId}
                chat={chat}
              />
            ) : null}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton label={t("agents.scrollToLatest")} />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

/** Drops the room kept under a new question, so the rating ends the thread. */
function ShowEnding({ hasEnded }: { hasEnded: boolean }) {
  const { scrollToEnd } = useMessageScroller();
  const { end: isReadingAbove } = useMessageScrollerScrollable();
  useEffect(() => {
    if (hasEnded && !isReadingAbove) scrollToEnd({ behavior: "auto" });
  }, [hasEnded, isReadingAbove, scrollToEnd]);
  return null;
}

/** A returning visitor's conversation is on its way. */
function RestoringSkeleton() {
  return (
    <>
      <Skeleton className="h-10 w-40 self-end rounded-2xl" />
      <Skeleton className="h-24 w-3/5 rounded-2xl" />
    </>
  );
}
