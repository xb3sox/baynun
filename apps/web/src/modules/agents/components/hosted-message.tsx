"use client";

import { lazy, memo, Suspense } from "react";

import { keepUnits } from "../../../../widget/src/markdown";
import { BRAND_EDGE } from "../lib/hosted-page";
import { ChatBubble } from "./chat-bubble";

const RichMessage = lazy(async () => ({
  default: (await import("./chat-message")).ChatMessage,
}));

// Only skip the Markdown parser for unambiguous single-line prose. In
// particular, links, entities, indentation and formatting go to SafeMarkdown.
const SIMPLE_REPLY = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} ,،؛؟?!'’…]*\.?$/u;

// The accent is the business's colour, and it only fills: a link is text.
// A list keeps its bullets at the text's edge, so long points line up.
const REPLY =
  "[&_a]:text-foreground [&_:is(ul,ol)]:mt-2 [&_:is(ul,ol)]:list-outside [&_:is(ul,ol)]:ps-5 [&_li]:my-0 [&_li]:ps-0.5 [&_li]:py-0.5";

interface HostedMessageProps {
  text: string;
  isUser: boolean;
  isHuman: boolean;
}

export const HostedMessage = memo(function HostedMessage({
  text: written,
  isUser,
  isHuman,
}: HostedMessageProps) {
  if (isUser) {
    return (
      <ChatBubble
        text={written}
        align="end"
        variant="default"
        className={BRAND_EDGE}
      />
    );
  }

  const text = keepUnits(written);
  const variant = isHuman ? "outline" : "secondary";
  if (!written || SIMPLE_REPLY.test(written))
    return <ChatBubble text={text} variant={variant} className={REPLY} />;

  return (
    <Suspense
      fallback={
        <ChatBubble
          // Bold marks are not words: no flash of them while this loads.
          text={text.replaceAll("**", "")}
          variant={variant}
          className={REPLY}
        />
      }
    >
      <RichMessage
        text={text}
        variant={variant}
        className={REPLY}
        markdown
        streaming
      />
    </Suspense>
  );
});
