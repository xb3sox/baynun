"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Count } from "@workspace/ui-web/count";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { formatDay } from "~/modules/common/records/format";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { inbox } from "../lib/api";
import {
  formatBadgeCount,
  formatClock,
  formatRelativeTime,
} from "../lib/format";
import {
  groupNotifications,
  notificationHref,
  notificationKind,
  notificationShowsBody,
  unreadCount,
} from "../lib/notifications";
import { ONE_LINE } from "../lib/one-line";
import { useInboxMutations } from "../lib/use-inbox-mutations";
import {
  HandoffAlertsToggle,
  useHandoffAlerts,
  useHandoffAlertsSetting,
} from "./handoff-alerts";

import type {
  NotificationGroupId,
  NotificationType,
} from "../lib/notifications";

interface Item {
  id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  resourceRef: string | null;
  readAt: string | null;
  createdAt: string;
}

/** A row says what the heading above it does not: how long ago, when, which day. */
const TIME_IN: Record<
  NotificationGroupId,
  (createdAt: string, language: string) => string
> = {
  today: (createdAt, language) => formatRelativeTime(createdAt, language),
  yesterday: formatClock,
  earlier: (createdAt, language) => formatDay(createdAt, language),
};

/**
 * The dashboard header bell: unread count, and a popover list with links to
 * what each notification is about. The count is server-rendered through the
 * seeded query and polls modestly (paused while the tab is hidden, unless handoff alerts are on).
 */
export function NotificationBell({
  organizationId,
  organizationSlug,
}: {
  organizationId: string;
  organizationSlug: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const id = useId();
  const [open, setOpen] = useState(false);
  const alertsOn = useHandoffAlertsSetting();
  // Alerts are for when the agent is elsewhere: keep polling while the tab
  // is hidden, but only for browsers that opted in.
  const query = useQuery({
    ...inbox.queries.notifications(organizationId),
    refetchIntervalInBackground: alertsOn,
  });
  const { markNotificationsRead } = useInboxMutations(organizationId);
  // The button that marks something read leaves the page with it, so the
  // focus goes to the list instead of getting lost.
  const list = useRef<HTMLDivElement>(null);
  const markRead = (notificationId?: string) => {
    list.current?.focus();
    markNotificationsRead.mutate({ organizationId, notificationId });
  };
  const items = (query.data?.notifications ?? []) as Item[];
  const count = unreadCount(items);
  const formatted = formatBadgeCount(count, i18n.language);
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const hrefs = {
    conversation: paths.inbox.conversation,
    leads: paths.leads,
    appointments: paths.appointments,
  };
  useHandoffAlerts(query.data?.notifications, hrefs.conversation);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="max-md:size-11 pointer-coarse:size-11"
            aria-label={
              count > 0
                ? t("inbox.notifications.openUnread", { count, formatted })
                : t("inbox.notifications.open")
            }
          />
        }
      >
        <span className="relative">
          <Icons.Bell aria-hidden />
          {count > 0 ? (
            <Count
              aria-hidden
              data-slot="notification-badge"
              className="absolute -end-2.5 -top-2.5 h-4.5 min-w-4.5 px-1"
            >
              {formatted}
            </Count>
          ) : null}
        </span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex max-h-[min(36rem,70dvh)] w-96 max-w-[calc(100vw-1rem)] flex-col gap-0 overflow-hidden p-0"
      >
        <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 ps-4 pe-2">
          <PopoverTitle className="text-[0.9375rem] font-semibold">
            {t("inbox.notifications.title")}
          </PopoverTitle>
          {count > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              className="text-primary hover:text-primary px-2 max-md:min-h-11"
              disabled={markNotificationsRead.isPending}
              onClick={() => markRead()}
            >
              {t("inbox.notifications.markAll")}
            </Button>
          ) : null}
        </div>
        <div
          ref={list}
          tabIndex={-1}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2 outline-none"
        >
          {query.isPending ? (
            <div
              role="status"
              aria-label={t("records.loading")}
              className="flex flex-col"
            >
              {[60, 48, 72].map((width) => (
                <div key={width} className="flex flex-col gap-2 py-2.5 ps-9">
                  <Skeleton className="h-4" style={{ width: `${width}%` }} />
                  <Skeleton className="h-3 w-20" />
                </div>
              ))}
            </div>
          ) : query.isError && items.length === 0 ? (
            <ErrorRetry
              className="py-6"
              title={t("inbox.notifications.loadError")}
              description={t("loadError.fix")}
              retryLabel={t("inbox.notifications.retry")}
              onRetry={() => query.refetch()}
            />
          ) : items.length === 0 ? (
            <EmptyState
              className="px-6 py-8"
              title={t("inbox.notifications.empty")}
              description={t("inbox.notifications.emptyDescription")}
            />
          ) : (
            groupNotifications(items).map((group) => (
              <section key={group.id} aria-labelledby={`${id}-${group.id}`}>
                <h3
                  id={`${id}-${group.id}`}
                  className="text-muted-foreground px-4 pt-2 pb-1 text-[0.8125rem]"
                >
                  {t(`inbox.notifications.groups.${group.id}`)}
                </h3>
                <ul>
                  {group.items.map((item) => (
                    <li key={item.id}>
                      <NotificationRow
                        item={item}
                        href={notificationHref(item, hrefs)}
                        time={TIME_IN[group.id](item.createdAt, i18n.language)}
                        onRead={() => markRead(item.id)}
                        onNavigate={() => setOpen(false)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        <HandoffAlertsToggle />
      </PopoverContent>
    </Popover>
  );
}

function NotificationRow({
  item,
  href,
  time,
  onRead,
  onNavigate,
}: {
  item: Item;
  href: string | null;
  time: string;
  onRead: () => void;
  onNavigate: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const kind = notificationKind(item);
  const unread = !item.readAt;
  // Stored bodies of handoffs and failed sends are technical English; only
  // the customer name or service of a lead or appointment, or an SLA alert's
  // policy name, is worth showing.
  const detail = notificationShowsBody(kind) ? item.body : null;
  const content = (
    <>
      <span
        aria-hidden
        className={cn(
          "mt-1.5 size-2 shrink-0 rounded-full",
          unread && "bg-primary",
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("text-sm", unread && "font-medium")}>
          {unread ? (
            <span className="sr-only">{t("inbox.notifications.unread")}: </span>
          ) : null}
          {t(`inbox.notifications.kinds.${kind}`)}
        </span>
        <span className="text-muted-foreground flex min-w-0 gap-1.5 text-[0.8125rem]">
          {detail ? (
            <>
              <bdi title={detail} className={ONE_LINE}>
                {detail}
              </bdi>
              <span aria-hidden>·</span>
            </>
          ) : null}
          <time dateTime={item.createdAt} className="shrink-0">
            {time}
          </time>
        </span>
      </span>
    </>
  );
  const rowClass =
    "focus-visible:outline-ring flex min-w-0 flex-1 items-start gap-3 py-2.5 ps-4 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid";

  return (
    <div
      className={cn(
        "group/notice flex items-center pe-2",
        href && "hover:bg-accent/60",
      )}
    >
      {href ? (
        <Link
          href={href}
          className={rowClass}
          onClick={() => {
            if (unread) onRead();
            onNavigate();
          }}
        >
          {content}
        </Link>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
      {unread ? (
        <Button
          size="icon-sm"
          variant="ghost"
          // Always in reach of the keyboard and of a finger; a mouse sees it
          // on the row it is over.
          className="text-muted-foreground shrink-0 opacity-0 transition-opacity group-hover/notice:opacity-100 focus-visible:opacity-100 max-md:size-11 max-md:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100"
          aria-label={`${t("inbox.notifications.markOne")}: ${t(`inbox.notifications.kinds.${kind}`)}`}
          title={t("inbox.notifications.markOne")}
          onClick={onRead}
        >
          <Icons.Check aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}
