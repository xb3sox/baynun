import { useLayoutEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback } from "@workspace/ui-web/avatar";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Count } from "@workspace/ui-web/count";

import { TurboLink as Link } from "~/modules/common/turbo-link";

import { formatRelativeTime } from "../lib/format";
import { labelDotClass } from "../lib/labels";
import { contactLabel, handlingStateOf } from "../lib/state";
import { ChannelIcon, HandlingStatus } from "./conversation-meta";
import { LabelChip } from "./label-chip";
import { RowPresence } from "./presence-indicator";
import { SlaBadge } from "./sla-badge";

import type { ConversationSummary } from "../lib/types";

/** Label dots per row (#288): a dot carries the colour, the name rides in
 * the title and the screen-reader text, so colour is never the only signal. */
const MAX_ROW_DOTS = 3;

export function ConversationRow({
  conversation,
  href,
  now,
  selected,
  hasLeft = false,
  onFocusLost,
  checked,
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
  /** Bulk selection (issue #517): a checkbox shows only while selecting. */
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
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
  const preview = conversation.lastMessage?.content ?? t("inbox.noMessages");
  const labels = conversation.labels;
  const waiting =
    !hasLeft && handlingStateOf(conversation.status) === "waiting";
  // How long the customer waits, which is also the order of these rows.
  const since =
    (waiting ? conversation.waitingSince : null) ?? conversation.lastMessageAt;
  const overflow = Math.max(0, labels.length - MAX_ROW_DOTS);

  return (
    <li ref={rowRef} data-row={conversation.id} className="flex border-b">
      {onCheckedChange ? (
        // Beside the link, never inside it: one control per element.
        <span className="flex items-center ps-3">
          <Checkbox
            checked={checked ?? false}
            onCheckedChange={(next) => onCheckedChange(next)}
            aria-label={t("inbox.bulk.selectOne", { name })}
          />
        </span>
      ) : null}
      <Link
        href={href}
        data-conversation-id={conversation.id}
        data-conversation-name={name}
        aria-current={selected ? "page" : undefined}
        className={cn(
          // Rows (BRAND §4.5): a hairline between them. A waiting customer has
          // the amber tint and a 4 px amber bar; the open row the accent fill.
          // Every row reserves the bar, so names line up.
          "group/row hover:bg-secondary focus-visible:outline-ring flex min-h-22 min-w-0 flex-1 items-center gap-3 border-s-4 border-s-transparent py-3 ps-3 pe-4 transition-colors duration-(--duration-micro) outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid",
          waiting && "border-s-warning bg-warning-tint",
          selected && "bg-accent hover:bg-accent",
        )}
      >
        <ContactInitial name={name} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {/* Line 1: name and time. */}
          <div className="flex items-baseline gap-2">
            {/* The text takes its own direction, so it truncates at its own
                end, but the box is only as wide as the text and sits at the
                row's start: a short Arabic name stays beside the avatar in
                the English inbox (#889). */}
            <span
              dir="auto"
              className={cn(
                "min-w-0 truncate text-base leading-normal",
                waiting
                  ? "font-bold"
                  : unread > 0
                    ? "font-semibold"
                    : "font-medium",
              )}
            >
              {name}
            </span>
            <span
              className={cn(
                "ms-auto shrink-0 text-xs",
                waiting ? "font-medium" : "text-muted-foreground",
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
          {/* Line 2: one-line preview, two lines while the customer waits. */}
          <p
            dir="auto"
            className={cn(
              "max-w-full self-start text-sm",
              waiting ? "line-clamp-2" : "truncate",
              waiting || unread > 0
                ? "text-foreground"
                : "text-muted-foreground",
            )}
          >
            {preview}
          </p>
          {/* Line 3: channel, one status word, SLA time left, label dots,
              presence, unread count. */}
          <div className="flex min-w-0 items-center gap-2">
            <ChannelIcon channel={conversation.channel} />
            {hasLeft ? (
              <span className="text-muted-foreground text-sm">
                {t("inbox.order.left")}
              </span>
            ) : (
              <HandlingStatus status={conversation.status} />
            )}
            {conversation.customStatus ? (
              <LabelChip
                name={conversation.customStatus.name}
                color={conversation.customStatus.color}
                className="min-w-0 shrink"
              />
            ) : null}
            <SlaBadge sla={conversation.sla} />
            {labels.length > 0 ? (
              <ul
                aria-label={t("inbox.labels.heading")}
                className="flex min-w-0 items-center gap-1"
              >
                {labels.slice(0, MAX_ROW_DOTS).map((label) => (
                  <li
                    key={label.id}
                    title={label.name}
                    className="flex items-center"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        labelDotClass(label.color),
                      )}
                    />
                    <span className="sr-only">{label.name}</span>
                  </li>
                ))}
                {overflow > 0 ? (
                  <li className="text-muted-foreground text-xs tabular-nums">
                    +{overflow}
                    <span className="sr-only">
                      {t("inbox.labels.more", { count: overflow })}
                    </span>
                  </li>
                ) : null}
              </ul>
            ) : null}
            <RowPresence conversationId={conversation.id} />
            {unread > 0 ? (
              <Count tone={waiting ? "warning" : "primary"} className="ms-auto">
                <span aria-hidden>{unread}</span>
                <span className="sr-only">{t("inbox.unread", { unread })}</span>
              </Count>
            ) : null}
          </div>
        </div>
      </Link>
    </li>
  );
}

/** The contact's initial on a square-ish indigo tile (Mirsal #271), shared by
 * the list rows and the contact panel. */
export function ContactInitial({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  return (
    <Avatar className={cn("size-9 rounded-lg", className)}>
      {/* On the open (indigo-tinted) row the tile turns to card so it stays
          visible. */}
      <AvatarFallback className="bg-accent text-accent-foreground group-aria-[current=page]/row:bg-card rounded-lg border-0 font-semibold">
        {Array.from(name)[0]?.toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}
