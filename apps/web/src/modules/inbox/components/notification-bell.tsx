"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { inbox } from "../lib/api";
import { formatBadgeCount, formatRelativeTime } from "../lib/format";
import {
  groupNotifications,
  notificationHref,
  notificationKind,
  notificationShowsBody,
  unreadCount,
} from "../lib/notifications";
import { useInboxMutations } from "../lib/use-inbox-mutations";
import {
  HandoffAlertsToggle,
  useHandoffAlerts,
  useHandoffAlertsSetting,
} from "./handoff-alerts";

import type { NotificationType } from "../lib/notifications";

interface Item {
  id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  resourceRef: string | null;
  readAt: string | null;
  createdAt: string;
}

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
  const [open, setOpen] = useState(false);
  const alertsOn = useHandoffAlertsSetting();
  // Alerts are for when the agent is elsewhere: keep polling while the tab
  // is hidden, but only for browsers that opted in.
  const query = useQuery({
    ...inbox.queries.notifications(organizationId),
    refetchIntervalInBackground: alertsOn,
  });
  const { markNotificationsRead } = useInboxMutations(organizationId);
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
            className="relative max-md:size-11 pointer-coarse:size-11"
            aria-label={
              count > 0
                ? t("inbox.notifications.openUnread", { count, formatted })
                : t("inbox.notifications.open")
            }
          />
        }
      >
        <Icons.Bell aria-hidden />
        {count > 0 ? (
          <span
            aria-hidden
            data-slot="notification-badge"
            className="bg-primary text-primary-foreground text-3xs absolute -end-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 leading-none font-medium tabular-nums"
          >
            {formatted}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-96 max-w-[calc(100vw-1rem)] gap-0 p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b p-3">
          <PopoverTitle>{t("inbox.notifications.title")}</PopoverTitle>
          <Button
            size="xs"
            variant="ghost"
            disabled={count === 0 || markNotificationsRead.isPending}
            onClick={() => markNotificationsRead.mutate({ organizationId })}
          >
            {t("inbox.notifications.markAll")}
          </Button>
        </div>
        <HandoffAlertsToggle />
        <div className="max-h-[min(24rem,60dvh)] overflow-y-auto">
          {query.isPending ? (
            <div
              role="status"
              aria-label={t("inbox.notifications.title")}
              className="flex flex-col gap-2 p-3"
            >
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : query.isError && items.length === 0 ? (
            <div className="flex items-center justify-between gap-2 p-4 text-sm">
              <div className="flex flex-col gap-0.5">
                <span>{t("inbox.notifications.loadError")}</span>
                <span className="text-muted-foreground">
                  {t("loadError.fix")}
                </span>
              </div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void query.refetch()}
              >
                {t("inbox.notifications.retry")}
              </Button>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-1 p-8 text-center">
              <p className="font-medium">{t("inbox.notifications.empty")}</p>
              <p className="text-muted-foreground text-sm">
                {t("inbox.notifications.emptyDescription")}
              </p>
            </div>
          ) : (
            groupNotifications(items).map((group) => (
              <section key={group.id}>
                <h3 className="text-muted-foreground bg-muted/40 px-3 py-1.5 text-xs font-medium">
                  {t(`inbox.notifications.groups.${group.id}`)}
                </h3>
                <ul className="divide-y">
                  {group.items.map((item) => (
                    <li key={item.id}>
                      <NotificationRow
                        item={item}
                        href={notificationHref(item, hrefs)}
                        language={i18n.language}
                        onRead={() =>
                          markNotificationsRead.mutate({
                            organizationId,
                            notificationId: item.id,
                          })
                        }
                        onNavigate={() => setOpen(false)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function NotificationRow({
  item,
  href,
  language,
  onRead,
  onNavigate,
}: {
  item: Item;
  href: string | null;
  language: string;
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
          unread ? "bg-primary" : "bg-transparent",
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("text-sm", unread && "font-semibold")}>
          {unread ? (
            <span className="sr-only">{t("inbox.notifications.unread")}: </span>
          ) : null}
          {t(`inbox.notifications.kinds.${kind}`)}
        </span>
        {detail ? (
          <span dir="auto" className="text-muted-foreground truncate text-xs">
            {detail}
          </span>
        ) : null}
        <time
          dateTime={item.createdAt}
          className="text-muted-foreground text-xs"
        >
          {formatRelativeTime(item.createdAt, language)}
        </time>
      </span>
    </>
  );
  const rowClass =
    "hover:bg-accent/60 focus-visible:outline-ring flex min-h-14 min-w-0 flex-1 items-start gap-2 px-3 py-2.5 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2";

  return (
    <div className="flex items-start">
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
          className="m-1.5 shrink-0"
          aria-label={`${t("inbox.notifications.markOne")}: ${t(`inbox.notifications.kinds.${kind}`)}`}
          onClick={onRead}
        >
          <Icons.Check aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}
