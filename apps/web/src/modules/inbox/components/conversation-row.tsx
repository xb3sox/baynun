import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback } from "@workspace/ui-web/avatar";
import { Checkbox } from "@workspace/ui-web/checkbox";

import { TurboLink as Link } from "~/modules/common/turbo-link";

import { formatRelativeTime } from "../lib/format";
import { labelDotClass } from "../lib/labels";
import { contactLabel } from "../lib/state";
import { ChannelIcon, HandlingBadge } from "./conversation-meta";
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
  selected,
  checked,
  onCheckedChange,
}: {
  conversation: ConversationSummary;
  href: string;
  selected: boolean;
  /** Bulk selection (issue #517): a checkbox shows only while selecting. */
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const name = contactLabel(conversation, t("inbox.guest"));
  const unread = conversation.unreadCount;
  const preview = conversation.lastMessage?.content ?? t("inbox.noMessages");
  const labels = conversation.labels;
  const overflow = Math.max(0, labels.length - MAX_ROW_DOTS);

  return (
    <li className="flex items-center">
      {onCheckedChange ? (
        // Beside the link, never inside it: one control per element.
        <span className="flex h-[4.5rem] items-center ps-3">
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
          // Mirsal rows (#271): inset tiles on the list, no hairline between
          // them; the open conversation is the one indigo-tinted tile.
          "group/row hover:bg-muted focus-visible:outline-ring mx-2 flex h-[4.5rem] min-w-0 flex-1 items-center gap-3 rounded-lg px-2.5 py-2 transition-colors duration-(--duration-micro) outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid",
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
                "min-w-0 truncate text-sm",
                unread > 0 ? "font-semibold" : "font-medium",
              )}
            >
              {name}
            </span>
            <time
              dateTime={conversation.lastMessageAt}
              className="text-muted-foreground text-2xs ms-auto shrink-0"
            >
              {formatRelativeTime(conversation.lastMessageAt, i18n.language)}
            </time>
          </div>
          {/* Line 2: one-line preview. */}
          <p
            dir="auto"
            className={cn(
              "max-w-full self-start truncate text-sm",
              unread > 0 ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {preview}
          </p>
          {/* Line 3: channel, one status badge, SLA time left, label dots,
              presence, unread count. */}
          <div className="flex min-w-0 items-center gap-2">
            <ChannelIcon channel={conversation.channel} />
            <HandlingBadge status={conversation.status} />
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
                  <li className="text-muted-foreground text-2xs tabular-nums">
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
              <span
                className={cn(
                  "bg-primary text-primary-foreground text-2xs ms-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 font-semibold tabular-nums",
                )}
              >
                <span aria-hidden>{unread}</span>
                <span className="sr-only">{t("inbox.unread", { unread })}</span>
              </span>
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
