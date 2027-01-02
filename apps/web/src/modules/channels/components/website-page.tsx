"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import { agentDomainsQuery } from "~/modules/agents/hooks/use-missing-address";
import { widgetActivityQuery } from "~/modules/agents/lib/widget-activity";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { AgentNotLive } from "./agent-not-live";
import { ChannelPage, RowsSkeleton } from "./channel-page";

import type { AgentOption } from "./agent-not-live";

/** The website chat is set up per agent, on its Deploy tab. */
export function WebsitePage({
  organizationId,
  organizationSlug,
  agents,
  agentsReady,
}: {
  organizationId: string;
  organizationSlug: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const routes = pathsConfig.dashboard.organization(organizationSlug);

  return (
    <ChannelPage channel="website">
      {!agentsReady ? (
        <RowsSkeleton />
      ) : agents.length === 0 ? (
        <div className="bg-card flex flex-col items-start gap-3 rounded-xl border p-4 sm:p-5">
          <p className="text-sm">{t("channels.website.empty")}</p>
          <Link href={routes.agents.index} className={buttonVariants()}>
            {t("channels.website.createAgent")}
          </Link>
        </div>
      ) : (
        <RecordList columns="minmax(0,1fr) auto auto">
          {agents.map((agent) => (
            <RecordRow key={agent.id}>
              <RecordLink
                render={<Link href={routes.agents.deploy(agent.id)} />}
                aria-label={t("channels.website.openDeployFor", {
                  name: agent.name,
                })}
              >
                <bdi>{agent.name}</bdi>
              </RecordLink>
              <RecordCell phone="below">
                {agent.isLive === false ? null : (
                  <SiteState
                    organizationId={organizationId}
                    agentId={agent.id}
                  />
                )}
              </RecordCell>
              <RecordCell phone="end">
                <span className="flex items-center gap-1">
                  {t("channels.website.openDeploy")}
                  <Icons.ArrowUpRight
                    aria-hidden="true"
                    className="size-4 rtl:-scale-x-100"
                  />
                </span>
              </RecordCell>
              <AgentNotLive agents={agents} agentId={agent.id} kind="website" />
            </RecordRow>
          ))}
        </RecordList>
      )}
    </ChannelPage>
  );
}

/** On a website: an allowed address, and seen there, as on the Deploy page. */
function SiteState({
  organizationId,
  agentId,
}: {
  organizationId: string;
  agentId: string;
}) {
  const { t } = useTranslation("dashboard");
  const sites = useQuery(agentDomainsQuery(organizationId, agentId)).data;
  const activity = useQuery(widgetActivityQuery(organizationId, agentId)).data;
  if (!sites || !activity) return null;
  const isOnSite =
    sites.domains.length > 0 &&
    !!(activity.embed ?? activity.lastConversationAt);
  return (
    <StatusDot tone={isOnSite ? "success" : "neutral"}>
      {t(isOnSite ? "channels.website.onSite" : "agents.deploy.notOnSite")}
    </StatusDot>
  );
}
