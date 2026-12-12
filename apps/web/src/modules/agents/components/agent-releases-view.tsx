"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { agentDetailQuery } from "../lib/agent-detail";
import { AgentStatus } from "./agent-status";

/** What is live now; "Publish release" in the header ships a new one. */
export function AgentReleasesView({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const query = useQuery(agentDetailQuery(orgId, agentId));
  const agent = query.data?.agent;

  if (!agent) return <Skeleton className="h-32 w-full" />;

  return (
    <Card>
      <CardHeader className="gap-1 p-4 sm:p-5">
        <CardTitle className="flex flex-wrap items-center gap-2">
          {t("agents.releasesTab.title")}
          <AgentStatus status={agent.status} />
        </CardTitle>
        <CardDescription>
          {agent.currentReleaseId
            ? t("agents.releasesTab.live")
            : t("agents.releasesTab.none")}
        </CardDescription>
      </CardHeader>
    </Card>
  );
}
