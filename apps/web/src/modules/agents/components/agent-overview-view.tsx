"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui-web/accordion";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { isolate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { formatCount } from "~/modules/overview/lib/format";

import { agents } from "../lib/api";
import { knowledgeFreshness } from "../lib/knowledge";
import { fetchSources, sourcesKey } from "../lib/knowledge-api";
import { AgentEmptyState } from "./agent-empty-state";
import {
  agentAnalyticsQuery,
  AgentTechnicalMetrics,
  AgentUnansweredInquiries,
} from "./agent-operational-panel";
import { AnsweringModel } from "./answering-model";

import type { ReactNode } from "react";

/**
 * The agent in owner language: answers given, questions left open and how
 * fresh its knowledge is. Model, temperature and latency sit under Advanced.
 */
export function AgentOverviewView({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";

  const query = useQuery(agents.queries.detail(orgId, agentId));

  if (!orgId || query.isLoading) {
    return <Skeleton className="h-48 w-full" />;
  }

  const data = query.data;
  if (!data)
    return (
      <AgentEmptyState
        icon={<Icons.TriangleAlert />}
        title={t("agents.loadError")}
        description={t("loadError.fix")}
      >
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t("agents.retry")}
        </Button>
      </AgentEmptyState>
    );
  const routes = pathsConfig.dashboard.organization(orgSlug).agents;

  return (
    <div className="flex flex-col gap-8">
      <AgentHealth
        orgId={orgId}
        agentId={agentId}
        unansweredHref={routes.unanswered(agentId)}
        knowledgeHref={`${routes.knowledge(agentId)}?add=website`}
      />

      <AgentUnansweredInquiries agentId={agentId} />

      <Accordion className="border-y">
        <AccordionItem value="advanced">
          <AccordionTrigger className="py-4 hover:no-underline">
            <span className="flex flex-col gap-1 text-start">
              <span className="font-heading font-semibold">
                {t("agents.health.advanced")}
              </span>
              <span className="text-muted-foreground text-sm font-normal">
                {t("agents.health.advancedHint")}
              </span>
            </span>
          </AccordionTrigger>
          <AccordionContent className="flex flex-col gap-6 pb-5">
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <h3 className="text-sm font-semibold">
                  {t("agents.overviewTitle")}
                </h3>
                <p className="text-muted-foreground text-sm">
                  {t("agents.overviewDescription", {
                    slug: isolate(data.agent.slug),
                  })}
                </p>
              </div>
              {data.latestVersion ? (
                <dl className="grid gap-4 md:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground text-xs font-medium">
                      {t("agents.modelLabel")}
                    </dt>
                    <dd className="text-sm font-medium">
                      <AnsweringModel
                        orgId={orgId}
                        stored={
                          data.activeModelName ?? data.latestVersion.modelName
                        }
                      />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground text-xs font-medium">
                      {t("agents.temperatureLabel")}
                    </dt>
                    <dd className="text-sm font-medium">
                      {data.latestVersion.temperature}
                    </dd>
                  </div>
                  <div className="md:col-span-2">
                    <dt className="text-muted-foreground text-xs font-medium">
                      {t("agents.promptLabel")}
                    </dt>
                    <dd
                      dir="auto"
                      className="bg-muted mt-1 rounded p-3 text-sm"
                    >
                      {data.latestVersion.systemPrompt}
                    </dd>
                  </div>
                  <div className="md:col-span-2">
                    <dt className="text-muted-foreground text-xs font-medium">
                      {t("agents.refusalPhraseLabel")}
                    </dt>
                    <dd dir="auto" className="text-sm">
                      {data.latestVersion.refusalPhrase}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="text-muted-foreground text-sm">
                  {t("home.metrics.noData")}
                </p>
              )}
            </div>
            <AgentTechnicalMetrics agentId={agentId} />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
}

function AgentHealth({
  orgId,
  agentId,
  unansweredHref,
  knowledgeHref,
}: {
  orgId: string;
  agentId: string;
  unansweredHref: string;
  knowledgeHref: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const analyticsQuery = useQuery(agentAnalyticsQuery(orgId, agentId));
  const sourcesQuery = useQuery({
    queryKey: sourcesKey(orgId, agentId),
    enabled: !!orgId && !!agentId,
    queryFn: () => fetchSources(orgId, agentId),
  });

  const metrics = analyticsQuery.data?.analytics;
  const freshness = sourcesQuery.data
    ? knowledgeFreshness(sourcesQuery.data)
    : null;
  const loading = <Skeleton className="h-7 w-16" />;
  const failed = (
    <span className="text-destructive text-sm font-normal">
      {t("agents.health.error")}
    </span>
  );

  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-heading text-lg font-semibold">
        {t("agents.health.title")}
      </h2>
      <dl className="grid gap-2 sm:grid-cols-3">
        <HealthItem
          label={t("agents.health.answers")}
          hint={t("agents.health.answersHint")}
        >
          {analyticsQuery.isPending
            ? loading
            : metrics
              ? formatCount(metrics.totalAgentMessages, i18n.language)
              : failed}
        </HealthItem>
        <HealthItem
          label={t("agents.health.unanswered")}
          hint={t("agents.health.unansweredHint")}
          action={
            <Button
              variant="link"
              size="sm"
              className="h-auto min-h-6 px-0"
              nativeButton={false}
              render={<TurboLink href={unansweredHref} />}
            >
              {t("agents.unanswered.open")}
            </Button>
          }
        >
          {analyticsQuery.isPending
            ? loading
            : metrics
              ? formatCount(metrics.openInquiries, i18n.language)
              : failed}
        </HealthItem>
        <HealthItem
          label={t("agents.health.freshness")}
          action={
            <Button
              variant="link"
              size="sm"
              className="h-auto min-h-6 px-0"
              nativeButton={false}
              render={<TurboLink href={knowledgeHref} />}
            >
              {t("agents.addSources")}
            </Button>
          }
        >
          {sourcesQuery.isPending ? (
            loading
          ) : !freshness ? (
            failed
          ) : freshness.kind === "failed" ? (
            <span className="text-destructive text-sm font-normal">
              {t("agents.health.freshnessFailed")}
            </span>
          ) : (
            <span className="text-lg">
              {freshness.kind === "synced"
                ? t("agents.health.freshnessSynced", {
                    time: formatRelativeTime(freshness.at, i18n.language),
                  })
                : freshness.kind === "pending"
                  ? t("agents.health.freshnessPending")
                  : t("agents.health.freshnessEmpty")}
            </span>
          )}
        </HealthItem>
      </dl>
      {analyticsQuery.isError || sourcesQuery.isError ? (
        <LoadErrorRow
          title={t("agents.health.error")}
          retryLabel={t("agents.retry")}
          onRetry={() => {
            if (analyticsQuery.isError) void analyticsQuery.refetch();
            if (sourcesQuery.isError) void sourcesQuery.refetch();
          }}
        />
      ) : null}
    </section>
  );
}

function HealthItem({
  label,
  hint,
  action,
  children,
}: {
  label: string;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="bg-muted/60 flex flex-col gap-1 rounded-xl p-4">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="font-heading text-3xl font-semibold tabular-nums">
        {children}
      </dd>
      {hint && <dd className="text-muted-foreground text-xs">{hint}</dd>}
      {action && <dd className="mt-auto pt-1">{action}</dd>}
    </div>
  );
}
