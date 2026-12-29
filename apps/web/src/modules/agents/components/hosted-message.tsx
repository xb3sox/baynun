"use client";

import { lazy, memo, Suspense } from "react";

import { ChatBubble } from "./chat-bubble";

const RichMessage = lazy(async () => ({
  default: (await import("./chat-message")).ChatMessage,
}));

// Only skip the Markdown parser for unambiguous single-line prose. In
// particular, links, entities, indentation and formatting go to SafeMarkdown.
const SIMPLE_REPLY = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} ,،؛؟?!'’…]*\.?$/u;

interface HostedMessageProps {
  text: string;
  isUser: boolean;
  isHuman: boolean;
}

export const HostedMessage = memo(function HostedMessage({
  text,
  isUser,
  isHuman,
}: HostedMessageProps) {
  if (isUser) {
    return <ChatBubble text={text} align="end" variant="secondary" />;
  }

  const variant = isHuman ? "outline" : "ai";
  const plain = <ChatBubble text={text} variant={variant} />;
  if (!text || SIMPLE_REPLY.test(text)) return plain;

  return (
    <Suspense fallback={plain}>
      <RichMessage text={text} variant={variant} markdown streaming />
    </Suspense>
  );
});
