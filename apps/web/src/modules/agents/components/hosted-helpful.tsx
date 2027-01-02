"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

type Vote = "up" | "down";

/**
 * "Was this helpful?" under the newest AI answer. The owner sees the votes
 * in the agent's health numbers; the visitor can change theirs. The server
 * does not send an earlier vote back, so a reload shows both thumbs again.
 */
export function HostedHelpful({
  agentId,
  conversationId,
  messageId,
  getToken,
}: {
  agentId: string;
  conversationId: string;
  messageId: string;
  getToken: () => string;
}) {
  const { t } = useTranslation("dashboard");
  const [vote, setVote] = useState<Vote | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [hasError, setHasError] = useState(false);

  const send = async (next: Vote) => {
    if (isSaving || next === vote) return;
    const before = vote;
    setVote(next);
    setHasError(false);
    setIsSaving(true);
    const isSaved = await fetch(
      `/api/widget/${encodeURIComponent(agentId)}/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/feedback`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Visitor-Token": getToken(),
        },
        body: JSON.stringify({ rating: next }),
      },
    ).then(
      (res) => res.ok,
      () => false,
    );
    setIsSaving(false);
    if (isSaved) return;
    setVote(before);
    setHasError(true);
  };

  return (
    <div
      role="group"
      aria-label={t("agents.hostedHelpfulAsk")}
      className="text-muted-foreground -ms-2 flex items-center gap-1 pointer-coarse:-ms-3.5 pointer-coarse:gap-0"
    >
      {(["up", "down"] as const).map((rating) => {
        const Thumb = rating === "up" ? Icons.ThumbsUp : Icons.ThumbsDown;
        const label =
          rating === "up"
            ? t("agents.hostedHelpfulYes")
            : t("agents.hostedHelpfulNo");
        return (
          <Button
            key={rating}
            type="button"
            variant="ghost"
            size="icon-sm"
            // The chosen thumb is solid: no box at the screen's edge.
            className="aria-pressed:text-foreground pointer-coarse:size-11 aria-pressed:[&_svg]:fill-current"
            aria-label={label}
            title={label}
            aria-pressed={vote === rating}
            onClick={() => void send(rating)}
          >
            <Thumb aria-hidden />
          </Button>
        );
      })}
      <span aria-live="polite" className="ps-1 text-xs">
        {hasError ? (
          <span className="text-destructive">
            {t("agents.hostedCsatError")}
          </span>
        ) : vote ? (
          t("agents.hostedHelpfulThanks")
        ) : null}
      </span>
    </div>
  );
}
