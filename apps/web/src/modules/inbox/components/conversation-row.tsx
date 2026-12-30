import { useLayoutEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Count } from "@workspace/ui-web/count";

import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { formatRelativeTime } from "../lib/format";
import { labelDotClass } from "../lib/labels";
import { contactLabel, handlingStateOf, viewCountLabel } from "../lib/state";
import { ChannelGlyph, HandlingStatus } from "./conversation-meta";
import { RowPresence } from "./presence-indicator";
import { SlaBadge } from "./sla-badge";

import type { ConversationSummary } from "../lib/types";

/**
 * One conversation: who and when, their last message, and a third line only
 * when there is something to say. The channel is the avatar's corner.
 */
export function ConversationRow({
  conversation,
  href,
  now,
  selected,
  hasLeft = false,
  onFocusLost,
  currentUserId,
  isSelecting = false,
  checked = false,
  onCheckedChange,
}: {
  conversation: ConversationSummary;
  /** From `useNow`, so the times move on. */
  now: number;
  href: string;
  selected: boolean;
  /** Only its place is kept: the server no longer lists it (#1058). */
  hasLeft?: boolean;
  /** The row is removed while focused; gets the ids of the rows after it. */
  onFocusLost?: (following: string[]) => void;
  currentUserId?: string;
  /**
   * Bulk selection (issue #517): a checkbox takes the avatar's place while
   * selecting. Before that a mouse finds it there on hover, which is one way in.
   */
  isSelecting?: boolean;
  checked?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const rowRef = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    const row = rowRef.current;
    return () => {
      if (!row?.contains(document.activeElement)) return;
      const rows = Array.from(row.parentElement?.children ?? []);
      onFocusLost?.(
        rows
          .slice(rows.indexOf(row) + 1)
          .map((next) => next.getAttribute("data-row") ?? ""),
      );
    };
  }, [onFocusLost]);
  const name = contactLabel(conversation, t("inbox.guest"));
  const unread = conversation.unreadCount;
  const { lastMessage, labels, customStatus, assignee, sla } = conversation;
  const state = handlingStateOf(conversation.status);
  const waiting = !hasLeft && state === "waiting";
  // How long the customer waits, which is also the order of these rows.
  const since =
    (waiting ? conversation.waitingSince : null) ?? conversation.lastMessageAt;
  const channel = t(`inbox.channels.${conversation.channel}`);
  const teammate =
    state === "human" && assignee?.id && assignee.id !== currentUserId
      ? (assignee.name || assignee.email)?.trim().split(/\s+/)[0]
      : undefined;
  const isDue =
    sla?.current?.state === "at_risk" || sla?.current?.state === "breached";
  const isUrgent = conversation.priority === "urgent";
  const [firstLabel] = labels;

  // The most pressing first; what does not fit is in the conversation.
  const facts = [
    waiting || state === "external" ? (
      <HandlingStatus key="status" status={conversation.status} />
    ) : null,
    isDue ? <SlaBadge key="sla" sla={sla} isPlain /> : null,
    isUrgent || conversation.priority === "high" ? (
      <span
        key="priority"
        className={cn(
          "shrink-0 font-medium",
          isUrgent ? "text-destructive" : "text-foreground",
        )}
      >
        <span className="sr-only">{t("inbox.priority")}: </span>
        {t(`inbox.sla.priorities.${conversation.priority}`)}
      </span>
    ) : null,
    teammate ? (
      <bdi key="teammate" className="min-w-0 truncate">
        {teammate}
      </bdi>
    ) : null,
    conversation.pinned ? (
      <span key="pinned" className="shrink-0">
        {t("inbox.pinned")}
      </span>
    ) : null,
    customStatus ? (
      <ColourWord
        key="custom"
        name={customStatus.name}
        color={customStatus.color}
      />
    ) : null,
    firstLabel ? (
      // The whole list of labels is read out below.
      <span key="label" aria-hidden className="flex min-w-6 items-center gap-1">
        <ColourWord name={firstLabel.name} color={firstLabel.color} />
        {labels.length > 1 ? (
          <span dir="ltr" className="shrink-0 tabular-nums">
            +{labels.length - 1}
          </span>
        ) : null}
      </span>
    ) : null,
  ]
    .filter((fact) => fact !== null)
    // A deadline is long, and there is room for one more word beside it.
    .slice(0, isDue ? 2 : 3);

  return (
    <li
      ref={rowRef}
      data-row={conversation.id}
      // Rows far from the screen are not drawn, so a long list stays quick.
      className="group/row after:bg-border relative [contain-intrinsic-size:auto_4rem] [content-visibility:auto] after:pointer-events-none after:absolute after:start-15 after:end-0 after:bottom-0 after:h-px last:after:hidden"
    >
      <Link
        href={href}
        data-conversation-id={conversation.id}
        data-conversation-name={name}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "hover:bg-muted focus-visible:outline-ring flex min-w-0 items-start gap-3 px-3 py-3 transition-colors duration-(--duration-micro) outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid max-md:py-3.5",
          (selected || (isSelecting && checked)) && "bg-accent hover:bg-accent",
        )}
      >
        <PersonAvatar
          name={name}
          channelIcon={<ChannelGlyph channel={conversation.channel} />}
          className={cn(
            "mt-0.5",
            isSelecting
              ? "opacity-0"
              : "pointer-fine:group-hover/row:opacity-0",
          )}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-baseline gap-2">
            {/* The text takes its own direction, so it truncates at its own
                end, but the box is only as wide as the text and sits at the
                row's start: a short Arabic name stays beside the avatar in
                the English inbox (#889). */}
            <span
              dir="auto"
              title={name}
              className={cn(
                "min-w-0 truncate text-sm leading-5",
                waiting || unread > 0 ? "font-semibold" : "font-medium",
              )}
            >
              {name}
            </span>
            <span className="sr-only">{channel}</span>
            <span
              className={cn(
                "ms-auto shrink-0 text-xs",
                waiting ? "text-warning font-medium" : "text-muted-foreground",
              )}
            >
              {waiting ? (
                <span className="sr-only">{t("inbox.waitingSince")} </span>
              ) : null}
              <time dateTime={since}>
                {formatRelativeTime(since, i18n.language, now)}
              </time>
            </span>
          </div>
          <div className="flex min-h-5 items-center gap-2">
            <p
              className={cn(
                "flex min-w-0 flex-1 gap-1 text-sm leading-5",
                unread > 0 ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {lastMessage?.senderType === "agent" ||
              lastMessage?.senderType === "human" ? (
                <span className="shrink-0">
                  {t(
                    lastMessage.senderType === "agent"
                      ? "inbox.preview.agent"
                      : "inbox.preview.team",
                  )}
                </span>
              ) : null}
              <span dir="auto" className="min-w-0 truncate">
                {lastMessage?.content ?? t("inbox.noMessages")}
              </span>
            </p>
            {unread > 0 ? (
              <Count dir="ltr" className="h-5 min-w-5">
                <span aria-hidden>{viewCountLabel(unread)}</span>
                <span className="sr-only">{t("inbox.unread", { unread })}</span>
              </Count>
            ) : null}
          </div>
          <div className="text-muted-foreground flex min-w-0 items-center gap-2.5 text-xs leading-5">
            {hasLeft ? (
              t("inbox.order.left")
            ) : (
              <>
                {waiting || state === "external" ? null : (
                  <span className="sr-only">
                    {t(`inbox.handling.${state}`)}
                  </span>
                )}
                {facts}
              </>
            )}
            {labels.length > 0 ? (
              <ul aria-label={t("inbox.labels.heading")} className="sr-only">
                {labels.map((label) => (
                  <li key={label.id}>{label.name}</li>
                ))}
              </ul>
            ) : null}
            <RowPresence conversationId={conversation.id} />
          </div>
        </div>
      </Link>
      {/* Beside the link, never inside it: one control per element. */}
      <span
        className={cn(
          "absolute start-1.5 top-2 z-10 flex size-12 items-center justify-center",
          !isSelecting &&
            "opacity-0 pointer-coarse:hidden pointer-fine:group-hover/row:opacity-100",
        )}
      >
        <Checkbox
          checked={checked}
          onCheckedChange={(next) => onCheckedChange(next)}
          aria-label={t("inbox.bulk.selectOne", { name })}
          // Keyboards go through "Select conversations": one stop per row.
          tabIndex={isSelecting ? 0 : -1}
          // The whole place of the avatar is the target.
          className="bg-background after:-inset-4"
        />
      </span>
    </li>
  );
}

/** A label or a status in words, with its colour as a dot. */
function ColourWord({ name, color }: { name: string; color: string }) {
  return (
    <span title={name} className="flex min-w-6 items-center gap-1.5">
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", labelDotClass(color))}
      />
      <span dir="auto" className="truncate">
        {name}
      </span>
    </span>
  );
}
