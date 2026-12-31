"use client";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";

import { pathsConfig } from "~/config/paths";
import { TurboLink as Link } from "~/modules/common/turbo-link";

import { AgentNotLive } from "./agent-not-live";
import { ChannelPage, RowsSkeleton } from "./channel-page";

import type { AgentOption } from "./agent-not-live";

/** The website chat is set up per agent, on its Deploy tab. */
export function WebsitePage({
  organizationSlug,
  agents,
  agentsReady,
}: {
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
        <RecordList columns="minmax(0,1fr) auto">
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
