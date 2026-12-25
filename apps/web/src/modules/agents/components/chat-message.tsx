"use client";

import { SafeMarkdown } from "~/modules/common/markdown/safe-markdown";

import { ChatBubble } from "./chat-bubble";

import type { ChatBubbleProps } from "./chat-bubble";

export function ChatMessage({
  markdown = false,
  streaming = false,
  ...props
}: ChatBubbleProps & {
  /** Model replies are markdown; anything a person typed is shown as typed. */
  markdown?: boolean;
  /** Live model output: hide half-typed markdown syntax. */
  streaming?: boolean;
}) {
  return (
    <ChatBubble {...props}>
      {markdown ? (
        <SafeMarkdown
          streaming={streaming}
          className={props.compact ? "text-base" : undefined}
        >
          {props.text}
        </SafeMarkdown>
      ) : null}
    </ChatBubble>
  );
}

export { BidiText } from "./chat-bubble";
export {
  ChatReplyAnnouncer,
  lastReply,
  type ChatReply,
} from "./chat-reply-announcer";
