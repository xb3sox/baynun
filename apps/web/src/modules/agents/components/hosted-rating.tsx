"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { isSessionRefused } from "./hosted-conversation";

import type { Csat } from "../lib/hosted-chat";
import type { HostedChat } from "./hosted-chat-state";

/** After the team closed the conversation: did the visitor get help? */
export function HostedRating({
  agentId,
  conversationId,
  chat,
}: {
  agentId: string;
  conversationId: string;
  chat: HostedChat;
}) {
  const { t } = useTranslation("dashboard");
  const { session, csat, setCsat, csatClock, visitorToken } = chat;
  const [isRating, setIsRating] = useState(false);
  const [hasError, setHasError] = useState(false);

  const rate = async (rating: Csat) => {
    if (isRating || rating === csat) return;
    const token = session.get()?.token ?? visitorToken ?? "";
    setIsRating(true);
    setHasError(false);
    try {
      const res = await fetch(
        `/api/widget/${encodeURIComponent(agentId)}/conversations/${encodeURIComponent(conversationId)}/csat`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "X-Visitor-Token": token,
          },
          body: JSON.stringify({ rating }),
        },
      );
      if (session.get()?.token === token && (await isSessionRefused(res))) {
        chat.clearSession();
        return;
      }
      if (res.status === 409) {
        // Reopened meanwhile: the fresh read hides the prompt.
        const hydrated = await chat
          .fetchHistory(conversationId, token)
          .catch(() => []);
        // Never over a turn in flight: its local copy is not stored yet.
        if (chat.isChatIdle()) chat.showHistory(conversationId, hydrated);
        return;
      }
      if (!res.ok) {
        setHasError(true);
        return;
      }
      setCsat(rating);
      csatClock.wrote();
    } catch {
      setHasError(true);
    } finally {
      setIsRating(false);
    }
  };

  return (
    <div
      role="group"
      aria-labelledby="hosted-csat-label"
      aria-busy={isRating}
      className="flex flex-wrap items-center gap-2 border-bs pt-4"
    >
      <p
        id="hosted-csat-label"
        aria-live="polite"
        className="basis-full text-sm"
      >
        {csat ? t("agents.hostedCsatThanks") : t("agents.hostedCsatAsk")}
      </p>
      {(["up", "down"] as const).map((rating) => {
        const isChosen = csat === rating;
        const Thumb = rating === "up" ? Icons.ThumbsUp : Icons.ThumbsDown;
        return (
          <Button
            key={rating}
            type="button"
            variant={isChosen ? "secondary" : "outline"}
            className="pointer-coarse:min-h-11 aria-pressed:[&_svg]:fill-current"
            aria-pressed={isChosen}
            onClick={() => void rate(rating)}
          >
            <Thumb aria-hidden />
            {rating === "up"
              ? t("agents.hostedCsatUp")
              : t("agents.hostedCsatDown")}
          </Button>
        );
      })}
      {hasError ? (
        <p role="alert" className="text-destructive basis-full text-sm">
          {t("agents.hostedCsatError")}
        </p>
      ) : null}
    </div>
  );
}
