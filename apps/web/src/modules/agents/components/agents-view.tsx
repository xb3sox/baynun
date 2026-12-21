"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { channels } from "~/modules/channels/lib/api";
import { canGoLive, canManageChannels } from "~/modules/channels/lib/state";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { isolate } from "~/modules/common/records/format";
import { normalizeSearchText } from "~/modules/common/records/normalize-search-text";
import { SearchField } from "~/modules/common/records/search-field";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { agents as agentQueries } from "../lib/api";
import { AgentEmptyState } from "./agent-empty-state";
import { AgentStatus } from "./agent-status";

import type { AgentStatsRow } from "../lib/api";

export function AgentsView() {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization, activeMember } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";

  const agentsQuery = useQuery({
    ...agentQueries.queries.list(orgId),
    enabled: !!orgId,
  });

  const agents = agentsQuery.data?.agents ?? [];
  const [search, setSearch] = useState("");
  const needle = normalizeSearchText(search);
  const visible = !needle
    ? agents
    : agents.filter((item) =>
        [item.name, item.slug].some((value) =>
          normalizeSearchText(value).includes(needle),
        ),
      );
  const statsQuery = useQuery({
    ...agentQueries.queries.stats(orgId),
    enabled: !!orgId && agents.length > 0,
  });
  const routes = pathsConfig.dashboard.organization(orgSlug).agents;
  const connections = useQuery({
    ...channels.queries.connections(orgId),
    enabled:
      !!orgId && agents.length > 0 && canManageChannels(activeMember?.role),
  });
  // One row for the whole list; each card still says its numbers are missing.
  const hasStatsError =
    agents.length > 0 && !agentsQuery.isError && statsQuery.isError;
  const dateFormat = cardDateFormat(i18n.language);

  return (
    <div className="flex w-full flex-col gap-6">
      <PageHeader
        title={t("agents.listTitle")}
        description={t("agents.listDescription", {
          name: isolate(activeOrganization?.name ?? ""),
        })}
        actions={
          agents.length > 0 && (
            <Button
              nativeButton={false}
              render={<TurboLink href={routes.new} />}
            >
              <Icons.Plus />
              {t("agents.newAgent")}
            </Button>
          )
        }
      />

      {hasStatsError && (
        <LoadErrorRow
          title={t("agents.statsError")}
          retryLabel={t("agents.retry")}
          onRetry={() => void statsQuery.refetch()}
        />
      )}

      {!orgId || agentsQuery.isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : agentsQuery.isError ? (
        <AgentEmptyState
          icon={<Icons.TriangleAlert />}
          title={t("agents.loadError")}
          description={t("loadError.fix")}
        >
          <Button variant="outline" onClick={() => void agentsQuery.refetch()}>
            {t("agents.retry")}
          </Button>
        </AgentEmptyState>
      ) : agents.length === 0 ? (
        <AgentEmptyState
          icon={<Icons.Brain />}
          title={t("agents.emptyTitle")}
          description={t("agents.emptyDescription")}
        >
          <Button nativeButton={false} render={<TurboLink href={routes.new} />}>
            <Icons.Plus />
            {t("agents.newAgent")}
          </Button>
        </AgentEmptyState>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {(agents.length > 1 || search) && (
            <div className="md:col-span-2">
              <SearchField
                value={search}
                onChange={setSearch}
                label={t("agents.searchList")}
              />
              {!visible.length && (
                <p role="status" className="text-muted-foreground mt-2 text-sm">
                  {t("agents.noMatches")}
                </p>
              )}
            </div>
          )}
          {visible.map((item) => {
            const hasHostedChat =
              item.status === "active" && !!item.currentReleaseId;
            const hasWhatsApp =
              canManageChannels(activeMember?.role) &&
              connections.data?.connections.some(
                (connection) =>
                  connection.agentId === item.id &&
                  connection.status === "connected" &&
                  !connection.sandbox &&
                  canGoLive(connection),
              );
            return (
              <Card key={item.id} className="flex min-w-0 flex-col">
                <CardHeader className="flex-row items-start gap-3 space-y-0 p-4 sm:p-5">
                  <span className="bg-accent text-accent-foreground grid size-10 shrink-0 place-items-center rounded-lg">
                    <Icons.Brain aria-hidden className="size-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h2 className="font-semibold">
                      <TurboLink
                        href={routes.detail(item.id)}
                        className="hover:text-primary inline-flex min-h-6 min-w-6 items-center break-all hover:underline"
                      >
                        <bdi dir="auto">{item.name}</bdi>
                      </TurboLink>
                    </h2>
                    <CardDescription className="break-words">
                      <bdi dir="auto">{item.description || item.slug}</bdi>
                      {item.description && agents.length > 1 && (
                        <bdi dir="ltr" className="mt-1 block truncate">
                          {item.slug}
                        </bdi>
                      )}
                    </CardDescription>
                  </div>
                  <AgentStatus status={item.status} />
                </CardHeader>
                <CardContent className="mt-auto flex flex-col gap-4 px-4 pb-4 sm:px-5 sm:pb-5">
                  <dl className="flex flex-wrap gap-x-6 gap-y-2 border-t pt-3 text-sm">
                    <div>
                      <dt className="text-muted-foreground text-xs">
                        {t("channels.agentTab.nav")}
                      </dt>
                      <dd className="mt-1 flex flex-wrap gap-1">
                        {hasHostedChat && (
                          <Badge variant="secondary">
                            {t("agents.hostedChatChannel")}
                          </Badge>
                        )}
                        {hasWhatsApp && (
                          <Badge variant="secondary">
                            {t("channels.whatsapp.title")}
                          </Badge>
                        )}
                        {!hasHostedChat && !hasWhatsApp && (
                          <span className="text-muted-foreground text-xs">
                            {t("agents.noChannelData")}
                          </span>
                        )}
                      </dd>
                    </div>
                  </dl>
                  <AgentStats
                    stats={statsQuery.data?.agents.find(
                      (row) => row.agentId === item.id,
                    )}
                    isLoading={statsQuery.isPending}
                    isError={statsQuery.isError}
                    dateFormat={dateFormat}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      nativeButton={false}
                      render={<TurboLink href={routes.knowledge(item.id)} />}
                    >
                      {t("agents.knowledge")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      nativeButton={false}
                      render={<TurboLink href={routes.detail(item.id)} />}
                    >
                      {t("agents.tabs.test")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface AgentStatsProps {
  readonly stats: AgentStatsRow | undefined;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly dateFormat: CardDateFormat;
}

/** Last-30-day numbers for one agent card (#287). */
function AgentStats({
  stats,
  isLoading,
  isError,
  dateFormat,
}: AgentStatsProps) {
  const { t, i18n } = useTranslation("dashboard");
  const percent = new Intl.NumberFormat(i18n.language, {
    style: "percent",
    numberingSystem: "latn",
  });
  const count = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });
  const noData = t("home.metrics.noData");
  const answerRate =
    stats && stats.aiReplies > 0
      ? percent.format(1 - stats.unanswered / stats.aiReplies)
      : noData;
  const last = stats?.lastConversationAt;

  const items = [
    {
      key: "conversations",
      label: t("agents.stats.conversations"),
      value: stats ? count.format(stats.conversations) : noData,
      isVolatile: false,
    },
    {
      key: "answerRate",
      label: t("agents.stats.answerRate"),
      value: answerRate,
      isVolatile: false,
    },
    {
      key: "lastActivity",
      label: t("agents.stats.lastActivity"),
      value: last ? (
        <time dateTime={last}>{dateFormat.format(new Date(last))}</time>
      ) : (
        noData
      ),
      // Visual captures mask the whole cell, not the <time> box: they swap
      // the date for a fixed text after it painted, and the narrower box
      // left the date's first ink (the "ر" tail of "ديسمبر") unmasked, a
      // pixel that some runs keep and others repaint.
      isVolatile: !!last,
    },
  ];

  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-xs">
        {isError ? t("agents.activityUnavailable") : t("agents.stats.period")}
      </p>
      <dl className="grid grid-cols-3 gap-3">
        {items.map((item) => (
          <div key={item.key} className="min-w-0">
            <dt className="text-muted-foreground truncate text-xs">
              {item.label}
            </dt>
            <dd
              className="mt-1 text-base font-semibold tabular-nums"
              data-volatile={item.isVolatile || undefined}
            >
              {isLoading ? (
                <Skeleton aria-busy="true" className="h-5 w-12" />
              ) : (
                item.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

type CardDateFormat = Pick<Intl.DateTimeFormat, "format">;

/**
 * Month as a word in both locales, as on the leads list ("15 ديسمبر" /
 * "Dec 15"; Arabic `dateStyle: "medium"` is all digits). The year shows only
 * when it is not the current one, so the date fits a 390 px card column.
 */
function cardDateFormat(locale: string): CardDateFormat {
  const options = { day: "numeric", month: "short", timeZone: "UTC" } as const;
  const short = new Intl.DateTimeFormat(locale, {
    ...options,
    numberingSystem: "latn",
  });
  const long = new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    ...options,
    year: "numeric",
  });
  const year = new Date().getUTCFullYear();
  return {
    format: (date) =>
      (new Date(date ?? Date.now()).getUTCFullYear() === year
        ? short
        : long
      ).format(date),
  };
}
