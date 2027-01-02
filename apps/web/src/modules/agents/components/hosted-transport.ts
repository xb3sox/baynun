import { DefaultChatTransport } from "ai";
import * as z from "zod";

import { isMessageKey } from "../lib/hosted-chat";
import { preChatRefusalFromResponse } from "../lib/pre-chat";
import { isSessionRefused } from "./hosted-conversation";

import type { createRetryTarget } from "../lib/hosted-chat";
import type { createPreChatStore } from "../lib/pre-chat";
import type { HostedSession } from "./hosted-conversation";
import type { UIMessage } from "ai";

interface HostedTransportOptions {
  agentId: string;
  /** Server notices (a timed-out turn) follow the page's language. */
  locale: string;
  /** Always holds the newest token. */
  session: HostedSession;
  /** Pre-chat answers until the server confirms them. */
  preChatBox: ReturnType<typeof createPreChatStore>;
  /** Retry answers a stored turn by id. */
  retryTarget: ReturnType<typeof createRetryTarget>;
  /** This device can no longer use its conversation. */
  onSessionRefused: () => void;
  /** The first message was refused for a form field. */
  onPreChatRefused: (
    refusal: NonNullable<ReturnType<typeof preChatRefusalFromResponse>>,
  ) => void;
  /** The conversation and token the server answered with. */
  onConversation: (ids: {
    conversationId: string | null;
    token: string | null;
  }) => void;
  /** This turn went to a person. */
  onEscalated: () => void;
  /** The AI's turn: whether the business was closed for it. */
  onAiTurn: (isClosed: boolean) => void;
}

/** Sends one visitor turn and keeps the page's conversation up to date. */
export function createHostedTransport({
  agentId,
  locale,
  session,
  preChatBox,
  retryTarget,
  onSessionRefused,
  onPreChatRefused,
  onConversation,
  onEscalated,
  onAiTurn,
}: HostedTransportOptions): DefaultChatTransport<UIMessage> {
  const customFetch: typeof fetch = async (url, init) => {
    const current = session.get();
    const currentConvId = current?.conversationId ?? null;
    const currentToken = current?.token ?? null;

    const nextHeaders = new Headers(init?.headers);
    if (currentToken) {
      nextHeaders.set("X-Visitor-Token", currentToken);
    }

    let nextInit: RequestInit = {
      ...init,
      headers: nextHeaders,
    };
    if (init?.body && typeof init.body === "string") {
      try {
        const parsedBody = z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(init.body));
        // The server keeps the conversation history; send only the new turn.
        const turn = z
          .array(z.looseObject({ id: z.unknown() }))
          .parse(parsedBody.messages)
          .slice(-1);
        nextInit = {
          ...nextInit,
          body: JSON.stringify({
            ...parsedBody,
            messages: turn,
            // The same each time this message is sent: it is stored once.
            messageKey: turn.map((m) => m.id).find(isMessageKey),
            conversationId: currentConvId ?? undefined,
            // A turn stored before its stream broke is not stored again.
            retryOfMessageId: retryTarget.forRequest(
              parsedBody.trigger,
              currentConvId,
            ),
            visitorId: session.visitorId(),
            channel: "hosted",
            // Pre-chat answers until the server confirms them (a failed
            // save is retried on the next turn).
            visitor: preChatBox.toSend() ?? undefined,
          }),
        };
      } catch {
        nextInit = { ...init, headers: nextHeaders };
      }
    }

    const res = await fetch(url, nextInit);
    retryTarget.answered(res.status);
    if (res.status === 422) {
      const refused = preChatRefusalFromResponse(
        await res
          .clone()
          .json()
          .catch(() => null),
      );
      if (refused) {
        onPreChatRefused(refused);
        return res;
      }
    }
    if (res.headers.get("X-Pre-Chat-Stored") === "true") {
      preChatBox.markStored();
    }
    if (currentConvId && (await isSessionRefused(res))) {
      // Start a new conversation once, with the same message.
      onSessionRefused();
      preChatBox.resend();
      return customFetch(url, init);
    }
    const headerConvId = res.headers.get("X-Conversation-Id");
    const headerToken = res.headers.get("X-Visitor-Token");
    retryTarget.record(headerConvId, res.headers.get("X-Visitor-Message-Id"));
    onConversation({ conversationId: headerConvId, token: headerToken });
    const token = headerToken ?? currentToken;
    if (headerConvId && token) session.save(headerConvId, token);
    if (res.headers.get("X-Escalated") === "true") onEscalated();
    else if (res.ok) onAiTurn(res.headers.get("X-Out-Of-Hours") === "true");
    return res;
  };

  return new DefaultChatTransport({
    api: `/api/widget/${encodeURIComponent(agentId)}/chat/stream`,
    fetch: customFetch,
    body: {
      channel: "hosted",
      locale,
    },
  });
}
