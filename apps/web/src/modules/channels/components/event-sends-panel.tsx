"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { channels } from "../lib/api";
import { eventSendStateKey, eventSkipReasonKey } from "../lib/events";

import type { Connection, EventSend } from "../lib/api";

/**
 * The send log of automatic messages (#532): each store or booking event a
 * mapped template handled, sent or skipped with the reason.
 */
export function EventSendsPanel({
  organizationId,
  organizationSlug,
  connections,
}: {
  organizationId: string;
  organizationSlug: string;
  connections: Connection[];
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(channels.queries.eventSends(organizationId));
  const sends = query.data?.sends ?? [];
  const routes = pathsConfig.dashboard.organization(organizationSlug);
  const numberOf = (connectionId: string | null) => {
    const conn = connections.find((c) => c.id === connectionId);
    return conn ? (conn.displayPhoneNumber ?? conn.phoneNumberId) : null;
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("channels.eventLog.title")}</CardTitle>
        <CardDescription>{t("channels.eventLog.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <div className="flex flex-col gap-2" aria-hidden="true">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : query.isError && !query.data ? (
          <LoadErrorRow
            title={t("channels.eventLog.loadError")}
            retryLabel={t("channels.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : sends.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("channels.eventLog.empty")}
          </p>
        ) : (
          <ul
            aria-label={t("channels.eventLog.title")}
            className="flex flex-col gap-2"
          >
            {sends.map((send) => (
              <EventSendRow
                key={send.id}
                send={send}
                businessNumber={numberOf(send.connectionId)}
                conversationHref={
                  send.conversationId
                    ? routes.inbox.conversation(send.conversationId)
                    : null
                }
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function EventSendRow({
  send,
  businessNumber,
  conversationHref,
}: {
  send: EventSend;
  businessNumber: string | null;
  conversationHref: string | null;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const state = eventSendStateKey(send);
  const reason = eventSkipReasonKey(send.reason);

  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge
            variant={
              state === "failed"
                ? "destructive"
                : state === "skipped"
                  ? "outline"
                  : "secondary"
            }
          >
            {t(`channels.eventLog.state.${state}`)}
          </Badge>
          <span className="font-medium">
            {t(`channels.events.event.${send.event}.title`)}
          </span>
          {send.contactPhone ? <bdi dir="ltr">{send.contactPhone}</bdi> : null}
          {businessNumber ? (
            <span className="text-muted-foreground">
              {t("channels.stuck.via")} <bdi dir="ltr">{businessNumber}</bdi>
            </span>
          ) : null}
          <span className="text-muted-foreground">
            {formatRelativeTime(send.createdAt, i18n.language)}
          </span>
        </div>
        {state === "skipped" ? (
          <p className="text-muted-foreground text-xs">
            {t(`channels.eventLog.reason.${reason}`)}
          </p>
        ) : null}
      </div>
      {conversationHref ? (
        <Link
          href={conversationHref}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          {t("channels.stuck.open")}
        </Link>
      ) : null}
    </li>
  );
}
