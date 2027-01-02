"use client";

import { lazy, memo, Suspense } from "react";

import { keepUnits } from "../../../../widget/src/markdown";
import { withoutCitations } from "../lib/hosted-chat";
import { BRAND_EDGE } from "../lib/hosted-page";
import { ChatBubble } from "./chat-bubble";

// A lost connection can stop it from loading: the answer is then shown plain,
// and the chat stays.
const RichMessage = lazy(() =>
  import("./chat-message").then(
    ({ ChatMessage }) => ({ default: ChatMessage }),
    () => ({ default: PlainMessage }),
  ),
);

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
  text: sent,
  isUser,
  isHuman,
}: HostedMessageProps) {
  if (isUser) {
    return (
      <ChatBubble
        text={sent}
        align="end"
        variant="default"
        className={BRAND_EDGE}
      />
    );
  }

  const written = isHuman ? sent : withoutCitations(sent);
  const text = keepUnits(written);
  const variant = isHuman ? "outline" : "secondary";
  if (!written || SIMPLE_REPLY.test(written))
    return <ChatBubble text={text} variant={variant} className={REPLY} />;

  return (
    <Suspense
      fallback={
        <PlainMessage text={text} variant={variant} className={REPLY} />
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

/** Bold marks are not words: none of them without the formatter. */
function PlainMessage({
  text,
  variant,
  className,
}: Pick<
  React.ComponentProps<typeof ChatBubble>,
  "text" | "variant" | "className"
>) {
  return (
    <ChatBubble
      text={text.replaceAll("**", "")}
      variant={variant}
      className={className}
    />
  );
}
