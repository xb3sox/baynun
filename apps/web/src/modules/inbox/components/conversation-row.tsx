import { useLayoutEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Count } from "@workspace/ui-web/count";
import { Icons } from "@workspace/ui-web/icons";

import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { formatRelativeTime, textDirection } from "../lib/format";
import { labelDotClass } from "../lib/labels";
import { ONE_LINE } from "../lib/one-line";
import {
  contactLabel,
  handlingStateOf,
  statusSentence,
  viewCountLabel,
} from "../lib/state";
import { ChannelGlyph, HandlingStatus } from "./conversation-meta";
import { LabelChip } from "./label-chip";
import { RowPresence } from "./presence-indicator";
import { SlaBadge } from "./sla-badge";

import type { ConversationSummary } from "../lib/types";

/** Out of the corner, so it never covers the letter; heavier lines at 12 px. */
const CHANNEL_BADGE =
  "*:data-[slot=avatar-badge]:-end-1.5 *:data-[slot=avatar-badge]:-bottom-1.5 *:data-[slot=avatar-badge]:text-foreground *:data-[slot=avatar-badge]:[&>svg]:stroke-[2.5]";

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
  isKept = false,
  onFocusLost,
  currentUserId,
  isSelecting: isSelectingRows = false,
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
  /**
   * The open conversation, no longer part of this list: it says its state, and
   * it is not one to select.
   */
  isKept?: boolean;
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
  // Every ticket of a conversation has the same customer: its title is the news.
  const ticketTitle = conversation.parentConversationId
    ? conversation.title?.trim()
    : undefined;
  const name = ticketTitle || contactLabel(conversation, t("inbox.guest"));
  const unread = conversation.unreadCount;
  const { lastMessage, labels, customStatus, assignee, sla } = conversation;
  const state = handlingStateOf(conversation.status);
  const waiting = !hasLeft && state === "waiting";
  const isSelecting = isSelectingRows && !isKept;
  // How long the customer waits, which is also the order of these rows.
  const since =
    (waiting ? conversation.waitingSince : null) ?? conversation.lastMessageAt;
  const channel = t(`inbox.channels.${conversation.channel}`);
  const teammate =
    state === "human" && assignee?.id && assignee.id !== currentUserId
      ? (assignee.name || assignee.email)?.trim().split(/\s+/)[0]
      : undefined;
  // A teammate's name already says who has a kept one.
  const showsState = waiting || state === "external" || (isKept && !teammate);
  const sentence = statusSentence(conversation, currentUserId);
  const isDue =
    sla?.current?.state === "at_risk" || sla?.current?.state === "breached";
  const isUrgent = conversation.priority === "urgent";
  const [firstLabel] = labels;
  // Guests have no name, and the agent says the same to all of them: their own
  // words tell them apart.
  const guestWords =
    lastMessage?.senderType === "agent" &&
    !contactLabel({ contact: conversation.contact, title: null }, "")
      ? conversation.lastCustomerMessage
      : null;
  const preview = guestWords ?? lastMessage?.content ?? t("inbox.noMessages");
  // The customer's own messages have no name before them.
  const sender = guestWords
    ? null
    : lastMessage?.senderType === "agent"
      ? "agent"
      : lastMessage?.senderType === "human"
        ? "team"
        : null;

  const isHighlighted = selected || (isSelecting && checked);

  // The most pressing first; what does not fit is in the conversation.
  const facts = [
    showsState ? (
      <HandlingStatus key="status" status={conversation.status}>
        {waiting ? (
          <>
            <span aria-hidden>{t("inbox.handling.waitingShort")}</span>
            <span className="sr-only">{t("inbox.handling.waiting")}</span>
          </>
        ) : sentence === "ai" || sentence === "mine" ? (
          t(`inbox.status.${sentence}`)
        ) : null}
      </HandlingStatus>
    ) : null,
    isDue ? <SlaBadge key="sla" sla={sla} isPlain /> : null,
    isUrgent || conversation.priority === "high" ? (
      <span
        key="priority"
        className={cn(
          "flex shrink-0 items-center gap-1 font-medium",
          isUrgent ? "text-destructive" : "text-foreground",
        )}
      >
        <Icons.Flag aria-hidden className="size-3.5" />
        <span className="sr-only">{t("inbox.priority")}: </span>
        {t(`inbox.sla.priorities.${conversation.priority}`)}
      </span>
    ) : null,
    teammate ? (
      <span key="teammate" className="flex min-w-0 items-center gap-1">
        <Icons.UserRound aria-hidden className="size-3.5 shrink-0" />
        <span className="sr-only">{t("inbox.contact.assignee")}: </span>
        <bdi className={ONE_LINE}>{teammate}</bdi>
      </span>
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
      <span
        key="label"
        aria-hidden
        title={firstLabel.name}
        className="flex min-w-0 items-center gap-1"
      >
        <LabelChip
          name={firstLabel.name}
          color={firstLabel.color}
          className={cn(
            "text-muted-foreground min-w-0 shrink overflow-visible bg-transparent font-normal",
            // The hairline is lost on the colour of a highlighted row.
            isHighlighted && "border-muted-foreground/40",
          )}
        />
        {labels.length > 1 ? (
          <span dir="ltr" className="shrink-0 tabular-nums">
            +{labels.length - 1}
          </span>
        ) : null}
      </span>
    ) : null,
  ]
    .filter((fact) => fact !== null)
    .slice(0, 3);

  return (
    <li
      ref={rowRef}
      data-row={conversation.id}
      // Rows far from the screen are not drawn, so a long list stays quick.
      // The hairline is on top: the next row would paint over one at the end.
      className={cn(
        "group/row after:bg-border relative [contain-intrinsic-size:auto_4rem] [content-visibility:auto] after:pointer-events-none after:absolute after:start-15 after:end-0 after:top-0 after:h-px first:after:hidden",
        // The usual hairline is lost on the colour of a highlighted row.
        isHighlighted && "after:bg-foreground/15",
      )}
    >
      <Link
        href={href}
        data-conversation-id={conversation.id}
        data-conversation-name={name}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "hover:bg-muted focus-visible:outline-ring flex min-w-0 items-start gap-3 px-3 py-3 transition-colors duration-(--duration-micro) outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid max-md:py-3.5",
          isHighlighted && "bg-accent hover:bg-accent",
        )}
      >
        <PersonAvatar
          name={name}
          channelIcon={<ChannelGlyph channel={conversation.channel} />}
          className={cn(
            "mt-0.5",
            CHANNEL_BADGE,
            // Cut out of the row, whatever its colour is now.
            isHighlighted
              ? "*:data-[slot=avatar-badge]:bg-accent *:data-[slot=avatar-badge]:ring-accent"
              : "*:data-[slot=avatar-badge]:bg-background *:data-[slot=avatar-badge]:ring-background group-hover/row:*:data-[slot=avatar-badge]:bg-muted group-hover/row:*:data-[slot=avatar-badge]:ring-muted",
            isSelecting
              ? "opacity-0"
              : !isKept && "pointer-fine:group-hover/row:opacity-0",
          )}
        />
        <div className="@container flex min-w-0 flex-1 flex-col">
          <div className="flex items-baseline gap-2">
            {/* The text takes its own direction, so it truncates at its own
                end, but the box is only as wide as the text and sits at the
                row's start: a short Arabic name stays beside the avatar in
                the English inbox (#889). */}
            {conversation.parentConversationId ? (
              <>
                <Icons.Ticket
                  aria-hidden
                  className="text-muted-foreground size-3.5 shrink-0 self-center"
                />
                <span className="sr-only">{t("inbox.tickets.label")}: </span>
              </>
            ) : null}
            <span
              dir="auto"
              title={name}
              className={cn(
                ONE_LINE,
                "text-sm leading-5",
                waiting || unread > 0 ? "font-semibold" : "font-medium",
              )}
            >
              {name}
            </span>
            <span className="sr-only">{channel}</span>
            <span
              className={cn(
                "ms-auto shrink-0 text-xs leading-5",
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
            {/* Starts where the name does, in both languages. The message has
                its own direction, so it is cut at its own end. */}
            <p
              className={cn(
                "me-auto flex min-w-0 gap-1 text-sm leading-5",
                unread > 0 ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {sender ? (
                <span className="shrink-0">
                  {t(`inbox.preview.${sender}`)}{" "}
                </span>
              ) : null}
              <bdi dir={textDirection(preview)} className={ONE_LINE}>
                {preview}
              </bdi>
            </p>
            {unread > 0 ? (
              <Count dir="ltr" className="h-5 min-w-5">
                <span aria-hidden>{viewCountLabel(unread)}</span>
                <span className="sr-only">{t("inbox.unread", { unread })}</span>
              </Count>
            ) : null}
          </div>
          <div
            className={cn(
              "text-muted-foreground flex min-w-0 items-center gap-2.5 text-xs leading-5",
              facts.length > 0 && "mt-0.5",
            )}
          >
            {hasLeft ? (
              t("inbox.order.left")
            ) : (
              <>
                {showsState ? null : (
                  <span className="sr-only">
                    {t(`inbox.handling.${state}`)}
                  </span>
                )}
                {facts.length > 0 ? (
                  // One line. A fact without room goes to the next one, out of
                  // sight: left out, never cut to a stub. Large text gets all
                  // its lines.
                  <span className="flex h-6 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 overflow-clip @max-[12rem]:h-auto">
                    {facts}
                  </span>
                ) : null}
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
      {isKept ? null : (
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
      )}
    </li>
  );
}

/** A status the team made, with its colour as a dot. */
function ColourWord({ name, color }: { name: string; color: string }) {
  return (
    <span title={name} className="flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", labelDotClass(color))}
      />
      <span dir="auto" className={ONE_LINE}>
        {name}
      </span>
    </span>
  );
}
