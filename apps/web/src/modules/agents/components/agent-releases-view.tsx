"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { fetchVersions, versionsKey } from "../flows/flows-api";
import { agents } from "../lib/api";
import { AgentStatus } from "./agent-status";

/** What is live now; "Publish release" in the header ships a new one. */
export function AgentReleasesView({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const query = useQuery(agents.queries.detail(orgId, agentId));
  const agent = query.data?.agent;

  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;
  const canPublish = usePermission({ agent: ["publish"] }).allowed;
  const history = useQuery({
    queryKey: versionsKey(orgId, agentId),
    queryFn: () => fetchVersions(orgId, agentId),
    enabled: !!orgId && !!agentId,
  });
  const date = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
    numberingSystem: "latn",
    calendar: "gregory",
  });
  if (query.isError || history.isError)
    return (
      <div role="alert" className="grid justify-items-start gap-2">
        {t("agents.flows.versions.loadError")}
        <Button
          variant="outline"
          onClick={() => {
            void query.refetch();
            void history.refetch();
          }}
        >
          {t("agents.retry")}
        </Button>
      </div>
    );
  if (!agent || !history.data) return <Skeleton className="h-32 w-full" />;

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
        {!canPublish && (
          <CardDescription>{t("agents.review.owner")}</CardDescription>
        )}
        {agent.currentReleaseId && (
          <Link
            href={routes.deploy(agentId)}
            className="text-primary mt-2 w-fit text-sm underline underline-offset-4"
          >
            {t("agents.review.verify")}
          </Link>
        )}
      </CardHeader>
      <section className="border-t p-4 sm:p-5">
        <h2 className="font-semibold">{t("agents.review.history")}</h2>
        {history.data.versions.length === 0 && (
          <p className="text-muted-foreground py-3 text-sm">
            {t("agents.flows.versions.empty")}
          </p>
        )}
        <ol className="divide-y">
          {history.data.versions.map((version) => (
            <li
              key={version.id}
              className="flex flex-wrap items-center gap-2 py-3 text-sm"
            >
              <span className="font-medium">
                {t("agents.review.version", { number: version.versionNumber })}
              </span>
              {agent.currentReleaseId && version.isLive ? (
                <span className="text-success">{t("agents.review.live")}</span>
              ) : version.id === query.data?.latestVersion?.id ? (
                <span className="text-muted-foreground">
                  {t("agents.review.draft")}
                </span>
              ) : null}
              <time
                dateTime={version.createdAt}
                className="text-muted-foreground ms-auto"
              >
                {date.format(new Date(version.createdAt))}
              </time>
            </li>
          ))}
        </ol>
        {history.data.versions.length > 1 && (
          <p className="text-muted-foreground mt-3 text-sm">
            <Link
              href={routes.flows(agentId)}
              className="text-primary underline underline-offset-4"
            >
              {t("agents.tabs.flows")}
            </Link>
            {" · "}
            {t("agents.review.scope")}
          </p>
        )}
      </section>
    </Card>
  );
}
