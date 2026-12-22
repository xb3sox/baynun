"use client";

import { cn } from "@workspace/ui";
import { Bubble, BubbleContent } from "@workspace/ui-web/bubble";

import { splitBidiIsolates } from "~/modules/common/markdown/bidi";
import { SafeMarkdown } from "~/modules/common/markdown/safe-markdown";

import type { ComponentProps } from "react";

type BubbleVariant = ComponentProps<typeof Bubble>["variant"];

/**
 * One chat bubble for the playground, inbox and hosted chat. Direction is
 * resolved from the text (`dir="auto"`), so a reply in Arabic reads right to
 * left in /en and an English one left to right in /ar. Tails and alignment
 * use logical sides and mirror with the page.
 */
export function ChatMessage({
  text,
  align = "start",
  variant = "default",
  markdown = false,
  streaming = false,
  compact = false,
  className,
}: {
  text: string;
  align?: "start" | "end";
  variant?: BubbleVariant;
  /** Model replies are markdown; anything a person typed is shown as typed. */
  markdown?: boolean;
  /** Live model output: hide half-typed markdown syntax. */
  streaming?: boolean;
  /** Smaller text, for dense lists such as the inbox thread. */
  compact?: boolean;
  className?: string;
}) {
  const textClassName = compact ? "text-sm" : undefined;
  return (
    <Bubble align={align} variant={variant}>
      <BubbleContent
        dir="auto"
        className={cn("[&:dir(rtl)]:leading-[1.75]", className)}
      >
        {markdown ? (
          <SafeMarkdown streaming={streaming} className={textClassName}>
            {text}
          </SafeMarkdown>
        ) : (
          <p className={cn("whitespace-pre-wrap", textClassName)}>
            <BidiText text={text} />
          </p>
        )}
      </BubbleContent>
    </Bubble>
  );
}

/** Plain text with URLs, emails, phone numbers and order IDs in <bdi>. */
export function BidiText({ text }: { text: string }) {
  return splitBidiIsolates(text).map(({ text: part, isolate }, index) =>
    // Segments never move, so the index is a stable key.
    isolate ? <bdi key={index}>{part}</bdi> : part,
  );
}

export {
  ChatReplyAnnouncer,
  lastReply,
  type ChatReply,
} from "./chat-reply-announcer";
