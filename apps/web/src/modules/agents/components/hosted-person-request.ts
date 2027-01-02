"use client";

import { useRef, useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";

import { withDeadline } from "../../../../widget/src/deadline";
import { isSessionRefused } from "./hosted-conversation";

import type { HostedChat } from "./hosted-chat-state";

/** Asking for a person: the same request before and after the first message. */
export function useHostedPersonRequest({
  agentId,
  chat,
  onAsked,
}: {
  agentId: string;
  chat: HostedChat;
  /** The team has the request. */
  onAsked: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const { session, handling, isLoading, conversationId, visitorToken } = chat;
  const [typedEmail, setTypedEmail] = useState<string | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  // Asked for once: the form before the chat may already have it.
  const email = typedEmail ?? chat.preChatEmail ?? "";
  const emailError = t("agents.preChat.errors.email.invalid");

  const ask = async () => {
    if (isAsking || isLoading || handling !== "ai") return;
    // Before the first turn: a refused email would leave a request for a
    // person that the team is never told about.
    const visitorEmail = email.trim();
    if (visitorEmail && !z.email().safeParse(visitorEmail).success) {
      setError(emailError);
      emailRef.current?.focus();
      return;
    }
    setIsAsking(true);
    setError(null);
    try {
      // The first turn establishes the visitor session. Keep the visitor's
      // unsent composer text private, then use the normal handoff endpoint.
      let id = conversationId;
      let token = visitorToken;
      if (!id && !token) {
        await chat.sendMessage(
          { text: t("agents.hostedSuggestedContact") },
          { body: { requestHandoff: true } },
        );
        const started = session.get();
        id = started?.conversationId ?? null;
        token = started?.token ?? null;
      }
      if (!id || !token) {
        setError(t("agents.escalateError"));
        return;
      }
      const res = await withDeadline(10_000, (signal) =>
        fetch(
          `/api/widget/${encodeURIComponent(agentId)}/conversations/${encodeURIComponent(id)}/escalate`,
          {
            method: "POST",
            signal,
            headers: {
              "content-type": "application/json",
              "X-Visitor-Token": token,
            },
            body: JSON.stringify({
              reason: "user_request",
              visitorEmail: visitorEmail || undefined,
            }),
          },
        ),
      );
      if (session.get()?.token === token && (await isSessionRefused(res))) {
        // The team never got it. Sending again starts a new conversation.
        chat.clearSession();
        setError(t("agents.escalateError"));
        return;
      }
      if (!res.ok) {
        setError(t("agents.escalateError"));
        return;
      }
      chat.setHandling((prev) => (prev === "ai" ? "waiting" : prev));
      onAsked();
      const hydrated = await chat.fetchHistory(id, token).catch(() => []);
      if (hydrated.length > 0) {
        chat.setMessages(hydrated);
      }
    } catch {
      setError(t("agents.escalateError"));
    } finally {
      setIsAsking(false);
    }
  };

  return {
    email,
    emailRef,
    setEmail: (value: string) => {
      setTypedEmail(value);
      setError(null);
    },
    isAsking,
    error,
    clearError: () => setError(null),
    isEmailRefused: error === emailError,
    ask,
  };
}

export type HostedPersonRequest = ReturnType<typeof useHostedPersonRequest>;
