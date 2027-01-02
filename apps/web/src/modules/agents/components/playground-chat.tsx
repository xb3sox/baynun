"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Bubble, BubbleContent } from "@workspace/ui-web/bubble";
import { Button } from "@workspace/ui-web/button";
import { Chip } from "@workspace/ui-web/chip";
import { Icons } from "@workspace/ui-web/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@workspace/ui-web/input-group";
import { Message, MessageContent } from "@workspace/ui-web/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@workspace/ui-web/message-scroller";
import { TypingDots } from "@workspace/ui-web/typing-dots";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { apiErrorFromChatError } from "../lib/api-error";
import { ChatMessage, ChatReplyAnnouncer, lastReply } from "./chat-message";

import type {
  CitationSource,
  PlaygroundChat as Chat,
  PlaygroundMessage,
} from "../hooks/use-playground-chat";
import type { KeyboardEvent, ReactNode, Ref } from "react";

/** One column for reading, however wide the page is. */
const COLUMN = "mx-auto w-full max-w-180";

/** The messages and the box to write in: the same in every test chat. */
export function PlaygroundChat({
  chat,
  suggestions,
  emptyNote,
  chatNote,
  composerRef,
  onAsk,
  onFix,
  renderSource,
}: {
  chat: Chat;
  suggestions: readonly string[];
  /** One line above an empty chat, e.g. why it is empty again. */
  emptyNote?: string;
  /** One line under the last message, e.g. that it is worth asking again. */
  chatNote?: string;
  composerRef?: Ref<HTMLTextAreaElement>;
  onAsk?: () => void;
  /** Left out for people who may not add knowledge. */
  onFix?: (messageId: string) => void;
  renderSource: (source: CitationSource) => ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const { messages, isBusy, error } = chat;
  const last = messages.at(-1);
  const isWaiting = isBusy && (!last || last.isCustomer);
  const latestReply = messages.findLast((message) => !message.isCustomer);

  const ask = (text: string) => {
    const isSent = chat.ask(text);
    if (isSent) onAsk?.();
    return isSent;
  };

  return (
    <>
      <ChatReplyAnnouncer
        reply={lastReply(chat.shownMessages)}
        isStreaming={isBusy}
        hasError={chat.hasFailed}
      />

      <div className="min-h-0 flex-1">
        <MessageScrollerProvider autoScroll>
          <MessageScroller>
            <MessageScrollerViewport
              role="region"
              aria-label={t("inbox.thread.label")}
            >
              <MessageScrollerContent className={cn(COLUMN, "gap-5 px-3 py-4")}>
                {messages.length === 0 && !isBusy ? (
                  <EmptyChat
                    note={emptyNote}
                    suggestions={suggestions}
                    onAsk={ask}
                  />
                ) : (
                  messages.map((message) => (
                    <MessageScrollerItem
                      key={message.id}
                      messageId={message.id}
                      scrollAnchor={message.isCustomer}
                    >
                      <ChatTurn
                        message={message}
                        isLatest={message === latestReply}
                        isStreaming={isBusy && message === last}
                        onFix={onFix}
                        renderSource={renderSource}
                      />
                    </MessageScrollerItem>
                  ))
                )}
                {isWaiting && (
                  <MessageScrollerItem messageId="typing">
                    <Message>
                      <Bubble variant="secondary">
                        <BubbleContent>
                          <TypingDots label={t("agents.typing")} />
                        </BubbleContent>
                      </Bubble>
                    </Message>
                  </MessageScrollerItem>
                )}
                {chatNote && messages.length > 0 && !isBusy && (
                  <p
                    role="status"
                    className="text-muted-foreground text-center text-[0.8125rem]"
                  >
                    {chatNote}
                  </p>
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton label={t("agents.scrollToLatest")} />
          </MessageScroller>
        </MessageScrollerProvider>
      </div>

      <div className={cn(COLUMN, "flex shrink-0 flex-col gap-2 px-3 pb-3")}>
        {error && (
          <div
            role="alert"
            className="border-destructive/20 bg-destructive/5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border py-2 ps-3 pe-2 text-sm"
          >
            <span className="text-destructive flex min-w-0 flex-1 basis-48 items-start gap-2">
              <Icons.TriangleAlert
                aria-hidden
                className="mt-0.5 size-4 shrink-0"
              />
              <span dir="auto">{chatErrorText(error, errorText)}</span>
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={chat.retry}
            >
              {t("agents.retry")}
            </Button>
          </div>
        )}
        <Composer ref={composerRef} isBusy={isBusy} onSend={ask} />
      </div>
    </>
  );
}

function EmptyChat({
  note,
  suggestions,
  onAsk,
}: {
  note?: string;
  suggestions: readonly string[];
  onAsk: (question: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    // The line and the examples under it share one width.
    <div className="mx-auto flex w-full max-w-110 flex-1 flex-col items-center justify-center gap-4 py-6 text-center text-sm">
      {note && (
        <p role="status" className="text-foreground font-medium">
          {note}
        </p>
      )}
      <p className="text-muted-foreground text-balance">
        {t("agents.playgroundEmpty")}
      </p>
      {suggestions.length > 0 && (
        <ul
          aria-label={t("agents.suggestionsLabel")}
          className="flex flex-wrap justify-center gap-2"
        >
          {suggestions.map((question) => (
            <li key={question} className="max-w-full">
              <Chip
                dir="auto"
                className="h-auto min-h-9 max-w-full py-1.5 text-start whitespace-normal max-md:min-h-11"
                onClick={() => onAsk(question)}
              >
                {question}
              </Chip>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ChatTurn({
  message,
  isLatest,
  isStreaming,
  onFix,
  renderSource,
}: {
  message: PlaygroundMessage;
  isLatest: boolean;
  isStreaming: boolean;
  onFix?: (messageId: string) => void;
  renderSource: (source: CitationSource) => ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  if (message.isCustomer) {
    return (
      <Message align="end">
        <MessageContent>
          <ChatMessage text={message.text} align="end" />
        </MessageContent>
      </Message>
    );
  }
  const canFix = !!onFix && !isStreaming && !!message.text;
  return (
    <Message>
      <MessageContent className="gap-1.5">
        <ChatMessage
          text={message.text}
          variant="secondary"
          markdown
          streaming
        />
        {message.sources.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-0.5">
            {message.sources.map((source) => (
              // The pill's own button and popover hang from this node.
              <div key={source.id} className="max-w-full">
                {renderSource(source)}
              </div>
            ))}
          </div>
        )}
        {canFix && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              "text-muted-foreground -ms-1 self-start px-2 transition-opacity duration-150",
              // An earlier reply shows it on hover, on focus and on touch.
              !isLatest &&
                "pointer-fine:opacity-0 pointer-fine:group-focus-within/message:opacity-100 pointer-fine:group-hover/message:opacity-100",
            )}
            onClick={() => onFix(message.id)}
          >
            <Icons.Pencil aria-hidden />
            {t("agents.fixAnswer.action")}
          </Button>
        )}
      </MessageContent>
    </Message>
  );
}

function Composer({
  ref,
  isBusy,
  onSend,
}: {
  ref?: Ref<HTMLTextAreaElement>;
  isBusy: boolean;
  /** Returns whether the text went out. */
  onSend: (text: string) => boolean;
}) {
  const { t } = useTranslation("dashboard");
  const [text, setText] = useState("");
  const canSend = !!text.trim() && !isBusy;

  const send = () => {
    if (onSend(text)) setText("");
  };

  return (
    <InputGroup className="rounded-lg">
      <InputGroupTextarea
        ref={ref}
        rows={1}
        // An empty box follows the page, so its hint does too.
        dir={text ? "auto" : undefined}
        aria-label={t("agents.messageLabel")}
        placeholder={t("agents.messagePlaceholder")}
        value={text}
        className="max-h-36 min-h-11 py-2.5 md:text-sm md:leading-6"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          // Enter also ends a word in some keyboards (IME): not a send.
          if (
            event.key !== "Enter" ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          )
            return;
          event.preventDefault();
          send();
        }}
      />
      <InputGroupAddon align="inline-end" className="self-end py-1">
        <InputGroupButton
          aria-label={t("agents.sendMessage")}
          size="icon-sm"
          // A finger gets 44 px around the smaller shape.
          className={cn(
            "relative max-md:size-9 max-md:after:absolute max-md:after:-inset-1",
            canSend && "text-primary",
          )}
          disabled={!canSend}
          onClick={send}
        >
          <Icons.SendHorizontal className="size-4 rtl:-scale-x-100" />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

/** A refused request (spend cap, quota) in the page's language. */
function chatErrorText(error: Error, errorText: (error: unknown) => string) {
  const apiError = apiErrorFromChatError(error);
  return apiError ? errorText(apiError) : error.message;
}
