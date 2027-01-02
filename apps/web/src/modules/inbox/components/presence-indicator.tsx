"use client";

import { useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";

import { joinNames } from "../lib/presence";
import { useConversationPresence } from "../lib/use-presence";

import type { ConversationPresence } from "../lib/presence";

/** Who else is in the open thread (issue #517), announced politely. */
export function ThreadPresence({ conversationId }: { conversationId: string }) {
  return <PresenceLine presence={useConversationPresence(conversationId)} />;
}

export function PresenceLine({ presence }: { presence: ConversationPresence }) {
  const { t, i18n } = useTranslation("dashboard");
  const { typing, viewing } = presence;
  return (
    // Always rendered, so a teammate arriving is announced.
    <div
      role="status"
      aria-label={t("inbox.presence.label")}
      className="text-muted-foreground mx-auto flex w-full max-w-180 flex-col gap-0.5 px-5.5 text-xs has-[p]:pb-2 md:px-7.5"
    >
      {typing.length > 0 ? (
        <p className="text-foreground flex items-center gap-1.5">
          <Icons.Pencil aria-hidden className="size-3.5 shrink-0" />
          <span dir="auto">
            {t("inbox.presence.typing", {
              names: joinNames(typing, i18n.language),
            })}
          </span>
        </p>
      ) : null}
      {viewing.length > 0 ? (
        <p className="flex items-center gap-1.5">
          <Icons.Eye aria-hidden className="size-3.5 shrink-0" />
          <span dir="auto">
            {t("inbox.presence.viewing", {
              names: joinNames(viewing, i18n.language),
            })}
          </span>
        </p>
      ) : null}
    </div>
  );
}

/** A list row's hint that teammates have the conversation open. */
export function RowPresence({ conversationId }: { conversationId: string }) {
  return <RowPresenceIcon presence={useConversationPresence(conversationId)} />;
}

export function RowPresenceIcon({
  presence,
}: {
  presence: ConversationPresence;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { typing, viewing } = presence;
  if (typing.length === 0 && viewing.length === 0) return null;
  const text = [
    typing.length > 0
      ? t("inbox.presence.typing", { names: joinNames(typing, i18n.language) })
      : null,
    viewing.length > 0
      ? t("inbox.presence.viewing", {
          names: joinNames(viewing, i18n.language),
        })
      : null,
  ]
    .filter(Boolean)
    .join(" ");
  const Icon = typing.length > 0 ? Icons.Pencil : Icons.Eye;
  return (
    <span
      title={text}
      className="text-muted-foreground flex shrink-0 items-center"
    >
      <Icon aria-hidden className="size-4" />
      <span className="sr-only">{text}</span>
    </span>
  );
}
