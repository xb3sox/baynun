"use client";

import { cn } from "@workspace/ui";
import { Bubble, BubbleContent } from "@workspace/ui-web/bubble";

import { splitBidiIsolates } from "~/modules/common/markdown/bidi";

import type { ComponentProps, ReactNode } from "react";

type BubbleVariant = ComponentProps<typeof Bubble>["variant"];

export interface ChatBubbleProps {
  text: string;
  align?: "start" | "end";
  variant?: BubbleVariant;
  /** 16 px at every width, for the inbox thread. */
  compact?: boolean;
  className?: string;
}

/**
 * One chat bubble for the playground, inbox and hosted chat. Direction is
 * resolved from the text (`dir="auto"`), so a reply in Arabic reads right to
 * left in /en and an English one left to right in /ar. The small corner and
 * alignment mirror with the page, not with the text.
 */
export function ChatBubble({
  text,
  align = "start",
  variant = "default",
  children,
  compact,
  className,
}: ChatBubbleProps & { children?: ReactNode }) {
  return (
    <Bubble align={align} variant={variant}>
      <BubbleContent dir="auto" className={className}>
        {children ?? (
          <p className={cn("whitespace-pre-wrap", compact && "text-base")}>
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
