"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { channels } from "~/modules/channels/lib/api";
import { canGoLive, canManageChannels } from "~/modules/channels/lib/state";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { ListToolbar } from "~/modules/common/records/list-toolbar";
import { normalizeSearchText } from "~/modules/common/records/normalize-search-text";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { agents as agentQueries } from "../lib/api";
import { AgentsList } from "./agents-list";
import { AgentsListLoading, useAgentsHeader } from "./agents-skeleton";

import type { AgentActivity, AgentChannels, AgentRowData } from "./agents-list";

/** Fewer are read at a glance. */
const SEARCH_FROM = 6;

/** Every agent of the workspace. A plan's agents always fit in one page. */
export function AgentsView() {
  const { t } = useTranslation("dashboard");
  const header = useAgentsHeader();
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";
  const canCreate = usePermission({ agent: ["create"] });
  const [search, setSearch] = useState("");

  const query = useQuery({
    ...agentQueries.queries.list(orgId),
    enabled: !!orgId,
  });
  const agents = query.data?.agents ?? [];
  const activity = useAgentsActivity(orgId, agents.length > 0);
  const channelsOf = useAgentsChannels(orgId, agents.length > 0);

  const needle = normalizeSearchText(search);
  const visible = agents.filter((agent) =>
    [agent.name, agent.slug].some((value) =>
      normalizeSearchText(value).includes(needle),
    ),
  );

  const newAgent = canCreate.allowed && (
    <Button
      nativeButton={false}
      render={
        <TurboLink
          href={pathsConfig.dashboard.organization(orgSlug).agents.new}
        />
      }
    >
      {t("agents.newAgent")}
    </Button>
  );

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      {/* An empty workspace has the button in the middle instead. */}
      <PageHeader {...header} actions={agents.length > 0 && newAgent} />
      {!query.data || (agents.length === 0 && canCreate.isLoading) ? (
        query.isError ? (
          <ErrorRetry
            title={t("agents.loadError")}
            description={t("loadError.fix")}
            retryLabel={t("agents.retry")}
            onRetry={() => query.refetch()}
          />
        ) : (
          <AgentsListLoading />
        )
      ) : agents.length === 0 ? (
        <EmptyState
          icon={<Icons.MessagesSquare />}
          title={t("agents.emptyTitle")}
          description={
            canCreate.allowed
              ? t("agents.emptyDescription")
              : t("agents.emptyMember")
          }
        >
          {newAgent}
        </EmptyState>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          {agents.length >= SEARCH_FROM && (
            <ListToolbar
              search={{
                value: search,
                onChange: setSearch,
                label: t("agents.searchList"),
              }}
            />
          )}
          {activity.hasFailed && (
            <LoadErrorRow
              title={t("agents.statsError")}
              retryLabel={t("agents.retry")}
              onRetry={activity.retry}
            />
          )}
          {visible.length > 0 ? (
            <AgentsList
              rows={visible}
              organizationSlug={orgSlug}
              activityOf={activity.of}
              channelsOf={channelsOf}
            />
          ) : (
            <EmptyState
              role="status"
              icon={<Icons.Search />}
              title={t("agents.noMatches")}
            >
              <Button variant="outline" onClick={() => setSearch("")}>
                {t("agents.clearSearch")}
              </Button>
            </EmptyState>
          )}
          {!activity.hasFailed && visible.length > 0 && (
            <p className="text-muted-foreground text-[0.8125rem]">
              {t("agents.stats.period")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Each agent's numbers of the last 30 days (#287). */
function useAgentsActivity(orgId: string, hasAgents: boolean) {
  const query = useQuery({
    ...agentQueries.queries.stats(orgId),
    enabled: !!orgId && hasAgents,
  });
  // Numbers that are there stay, also when a later refresh fails.
  const hasFailed = query.isError && !query.data;
  return {
    hasFailed,
    retry: () => query.refetch(),
    of: (agent: AgentRowData): AgentActivity =>
      hasFailed
        ? { state: "failed" }
        : query.data
          ? {
              state: "ready",
              stats: query.data.agents.find((row) => row.agentId === agent.id),
            }
          : { state: "loading" },
  };
}

/** Where customers reach each agent. */
function useAgentsChannels(orgId: string, hasAgents: boolean) {
  const { t } = useTranslation("dashboard");
  const { activeMember } = useActiveOrganization();
  // The server tells only owners and admins which numbers are connected.
  const canSee = canManageChannels(activeMember?.role);
  const { data } = useQuery({
    ...channels.queries.connections(orgId),
    enabled: !!orgId && hasAgents && canSee,
  });

  return (agent: AgentRowData): AgentChannels => {
    // A paused agent's chat page still takes messages, for the team.
    const hasHostedChat =
      (agent.status === "active" || agent.status === "paused") &&
      !!agent.currentReleaseId;
    const hasWhatsApp =
      canSee &&
      data?.connections.some(
        (connection) =>
          connection.agentId === agent.id &&
          connection.status === "connected" &&
          !connection.sandbox &&
          canGoLive(connection),
      );
    const connected = [
      ...(hasHostedChat
        ? [{ channel: "hosted", name: t("agents.hostedChatChannel") } as const]
        : []),
      ...(hasWhatsApp
        ? [{ channel: "whatsapp", name: t("channels.whatsapp.title") } as const]
        : []),
    ];
    // "None" only when both are known.
    return connected.length > 0 || (canSee && data) ? connected : null;
  };
}
