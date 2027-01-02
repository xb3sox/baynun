"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as z from "zod";

import type { PlaygroundTurn } from "../lib/playground";
import type { UIMessage } from "ai";

const messageSourceSchema = z.object({
  id: z.string(),
  citationIndex: z.number(),
  quotedContent: z.string(),
  similarityScore: z.number(),
  sourceName: z.string().nullable(),
  pageNumber: z.number().nullable(),
});

const conversationDetailSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string(),
      senderType: z.enum(["visitor", "agent", "human"]),
      content: z.string(),
      sources: z.array(messageSourceSchema).optional(),
    }),
  ),
});

export type CitationSource = z.infer<typeof messageSourceSchema>;

/** One message of the test chat, with the sources its reply used. */
export interface PlaygroundMessage extends PlaygroundTurn {
  readonly id: string;
  readonly isCustomer: boolean;
  readonly sources: readonly CitationSource[];
}

interface PlaygroundChatOptions {
  readonly orgId: string;
  readonly agentId: string;
  /** The newest version answers instead of the live one. */
  readonly isDraft: boolean;
  /** Language of the server's own notices (a timed-out turn). */
  readonly locale: string;
  /** Where the conversation is remembered; another key is another chat. */
  readonly storageKey: string;
  /**
   * What the conversation is about. A new value starts a new one: a
   * conversation is never answered by two versions (#1074).
   */
  readonly topic: string;
  /** Every key a new conversation forgets. */
  readonly ownKeys: readonly string[];
}

/** The operator's private chat with one agent: sending, sources, reload. */
export function usePlaygroundChat({
  orgId,
  agentId,
  isDraft,
  locale,
  storageKey,
  topic,
  ownKeys,
}: PlaygroundChatOptions) {
  const [isStrict, setIsStrict] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [turnSources, setTurnSources] = useState<CitationSource[][]>([]);
  const [selectedSource, setSelectedSource] = useState<CitationSource | null>(
    null,
  );
  // Counts the new conversations: details asked for before one are dropped.
  const resets = useRef(0);

  const fetchConversationDetails = useCallback(
    async (convId: string): Promise<UIMessage[]> => {
      if (!orgId) return [];
      const startedAt = resets.current;
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agentId}/chat/conversations/${convId}`,
        { credentials: "include" },
      );
      if (!res.ok) return [];
      const parsed = conversationDetailSchema.safeParse(await res.json());
      if (!parsed.success || startedAt !== resets.current) return [];

      const byAssistantTurn: CitationSource[][] = [];
      const uiMsgs: UIMessage[] = parsed.data.messages.map((m) => {
        if (m.senderType !== "visitor") {
          byAssistantTurn.push(m.sources ?? []);
        }
        return {
          id: m.id,
          role: m.senderType === "visitor" ? "user" : "assistant",
          parts: [{ type: "text", text: m.content }],
        };
      });
      setTurnSources(byAssistantTurn);
      const latestTurnSources =
        [...byAssistantTurn].reverse().find((list) => list.length > 0) ?? [];
      setSelectedSource((prev) => prev ?? latestTurnSources[0] ?? null);
      return uiMsgs;
    },
    [orgId, agentId],
  );

  const transport = useMemo(() => {
    const customFetch: typeof fetch = async (url, init) => {
      const currentConvId =
        conversationId ??
        (typeof window !== "undefined"
          ? window.sessionStorage.getItem(storageKey)
          : null);
      let nextInit = init;
      if (init?.body && typeof init.body === "string" && currentConvId) {
        try {
          const parsedBody = z
            .record(z.string(), z.unknown())
            .parse(JSON.parse(init.body));
          nextInit = {
            ...init,
            body: JSON.stringify({
              ...parsedBody,
              conversationId: currentConvId,
            }),
          };
        } catch {
          nextInit = init;
        }
      }
      const res = await fetch(url, nextInit);
      const headerConvId = res.headers.get("X-Conversation-Id");
      if (headerConvId && !init?.signal?.aborted) {
        setConversationId(headerConvId);
        if (typeof window !== "undefined") {
          window.sessionStorage.setItem(storageKey, headerConvId);
        }
      }
      return res;
    };

    return new DefaultChatTransport({
      api: `/api/organizations/${orgId}/agents/${agentId}/chat/stream`,
      fetch: customFetch,
      body: {
        minScoreThreshold: isStrict ? 0.75 : 0.25,
        locale,
        ...(isDraft ? { draft: true } : {}),
      },
    });
  }, [orgId, agentId, isStrict, storageKey, conversationId, locale, isDraft]);

  const {
    messages: allMessages,
    setMessages,
    sendMessage,
    status,
    error,
    regenerate,
    stop,
  } = useChat({
    // Another id is another chat: a running answer stays in the old one.
    id: storageKey,
    transport,
    onFinish: ({ isAbort }) => {
      if (isAbort) return;
      const activeConvId =
        conversationId ??
        (typeof window !== "undefined"
          ? window.sessionStorage.getItem(storageKey)
          : null);
      if (activeConvId) {
        void fetchConversationDetails(activeConvId);
      }
    },
  });

  const forget = (keys: readonly string[]) => {
    void stop();
    resets.current += 1;
    setConversationId(null);
    setMessages([]);
    setTurnSources([]);
    setSelectedSource(null);
    if (typeof window !== "undefined") {
      for (const key of keys) window.sessionStorage.removeItem(key);
    }
  };

  // The switch, a link, back, the address or a save: each change starts a
  // new conversation. Runs before the saved one is read below.
  const lastRender = useRef({ topic, stop, storageKey });
  useEffect(() => {
    const last = lastRender.current;
    lastRender.current = { topic, stop, storageKey };
    if (last.topic === topic) return;
    void last.stop();
    forget([last.storageKey, ...ownKeys]);
  });

  useEffect(() => {
    if (!orgId || typeof window === "undefined") return;
    const saved = window.sessionStorage.getItem(storageKey);
    if (!saved) return;

    let cancelled = false;
    async function hydrate() {
      const hydrated = await fetchConversationDetails(saved!);
      if (cancelled) return;
      setConversationId(saved);
      if (hydrated.length > 0) {
        setMessages(hydrated);
      }
    }
    void hydrate();

    return () => {
      cancelled = true;
    };
  }, [orgId, storageKey, fetchConversationDetails, setMessages]);

  const isBusy = ["submitted", "streaming"].includes(status);
  let replies = 0;
  const messages = allMessages
    .filter((message) => ["assistant", "user"].includes(message.role))
    .map((message): PlaygroundMessage => {
      const isCustomer = message.role === "user";
      return {
        id: message.id,
        role: message.role,
        text: messageText(message),
        isCustomer,
        sources: isCustomer ? [] : (turnSources[replies++] ?? []),
      };
    });

  return {
    /** What the reply announcer reads. */
    shownMessages: allMessages.filter((message) =>
      ["assistant", "user"].includes(message.role),
    ),
    messages,
    isBusy,
    error,
    hasFailed: status === "error",
    canReset: conversationId !== null || messages.length > 0,
    retry: () => void regenerate(),
    reset: () => forget(ownKeys),
    /** Returns false when there is nothing to send or a reply is running. */
    ask: (text: string) => {
      const value = text.trim();
      if (!value || isBusy) return false;
      void sendMessage({ text: value });
      return true;
    },
    isStrict,
    setIsStrict,
    selectedSource,
    setSelectedSource,
  };
}

export type PlaygroundChat = ReturnType<typeof usePlaygroundChat>;

function messageText(message: UIMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}
