"use client";

import { useQuery } from "@tanstack/react-query";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { formatCount } from "~/modules/overview/lib/format";

import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { knowledgeFreshness } from "../lib/knowledge";
import { fetchSources, sourcesKey } from "../lib/knowledge-api";
import { AnsweringModel } from "./answering-model";

import type { ReactNode } from "react";

const analyticsResponseSchema = z.object({
  analytics: z.object({
    totalConversations: z.number(),
    resolutionRate: z.number().nullable(),
    totalAgentMessages: z.number(),
    avgLatencyMs: z.number(),
    p95LatencyMs: z.number(),
    totalEstimatedCostUsd: z.number(),
    totalLeads: z.number(),
    openInquiries: z.number(),
  }),
});

const agentAnalyticsQuery = (orgId: string, agentId: string) => ({
  queryKey: ["agent-analytics", orgId, agentId],
  enabled: !!orgId && !!agentId,
  queryFn: async () => {
    const res = await fetch(
      `/api/organizations/${orgId}/agents/${agentId}/analytics`,
      { credentials: "include" },
    );
    if (!res.ok) throw new Error(`Failed to load analytics (${res.status})`);
    return analyticsResponseSchema.parse(await res.json());
  },
});

/**
 * How the agent does, in the owner's words: answers given, questions left
 * open, how fresh its knowledge is. Engineering numbers stay closed below.
 */
export function AgentHealthGroup({
  agentId,
  idPrefix,
}: {
  agentId: string;
  /** Shown beside the chat and in a sheet: ids need a prefix. */
  idPrefix: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;
  const analytics = useQuery(agentAnalyticsQuery(orgId, agentId));
  const sources = useQuery({
    queryKey: sourcesKey(orgId, agentId),
    enabled: !!orgId && !!agentId,
    queryFn: () => fetchSources(orgId, agentId),
  });
  const metrics = analytics.data?.analytics;
  const freshness = sources.data ? knowledgeFreshness(sources.data) : null;
  const hasFailed =
    (analytics.isError && !metrics) || (sources.isError && !freshness);

  return (
    <section aria-labelledby={`${idPrefix}-health`} className="flex flex-col">
      <h2 id={`${idPrefix}-health`} className="pb-1 text-sm font-semibold">
        {t("agents.health.group")}
      </h2>
      {hasFailed && (
        <LoadErrorRow
          title={t("agents.health.error")}
          retryLabel={t("agents.retry")}
          onRetry={() => {
            if (analytics.isError) void analytics.refetch();
            if (sources.isError) void sources.refetch();
          }}
        />
      )}
      <dl className="flex flex-col text-sm">
        {(metrics ?? analytics.isPending) && (
          <>
            <HealthRow label={t("agents.health.answers")}>
              {metrics ? (
                formatCount(metrics.totalAgentMessages, i18n.language)
              ) : (
                <Pending />
              )}
            </HealthRow>
            <HealthRow label={t("agents.health.unanswered")}>
              {metrics ? (
                <HealthLink
                  href={routes.unanswered(agentId)}
                  label={t("agents.shell.unansweredCount", {
                    count: formatCount(metrics.openInquiries, i18n.language),
                  })}
                >
                  {formatCount(metrics.openInquiries, i18n.language)}
                </HealthLink>
              ) : (
                <Pending />
              )}
            </HealthRow>
          </>
        )}
        {(freshness ?? sources.isPending) && (
          <HealthRow label={t("agents.health.freshness")}>
            {!freshness ? (
              <Pending />
            ) : freshness.kind === "empty" ? (
              <HealthLink href={`${routes.knowledge(agentId)}?add=website`}>
                {t("agents.addSources")}
              </HealthLink>
            ) : (
              <HealthLink
                href={routes.knowledge(agentId)}
                className={
                  freshness.kind === "failed" ? "text-destructive" : undefined
                }
              >
                {freshness.kind === "failed"
                  ? t("agents.health.freshnessFailed")
                  : freshness.kind === "pending"
                    ? t("agents.health.freshnessPending")
                    : t("agents.health.freshnessSynced", {
                        time: formatRelativeTime(freshness.at, i18n.language),
                      })}
              </HealthLink>
            )}
          </HealthRow>
        )}
      </dl>
      <TechnicalDetails orgId={orgId} metrics={metrics} />
    </section>
  );
}

function TechnicalDetails({
  orgId,
  metrics,
}: {
  orgId: string;
  metrics: z.infer<typeof analyticsResponseSchema>["analytics"] | undefined;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { detail } = useAgentWorkspace();
  const version = detail?.latestVersion;
  const noData = t("home.metrics.noData");
  const seconds = (ms: number) =>
    ms
      ? new Intl.NumberFormat(i18n.language, {
          style: "unit",
          unit: "second",
          maximumFractionDigits: 1,
          numberingSystem: "latn",
        }).format(ms / 1000)
      : noData;

  if (!metrics && !version) return null;

  return (
    // No padding on the panel itself: it would show while the row is closed.
    <Disclosure
      label={t("agents.health.technical")}
      className="mt-1"
      contentClassName="p-0"
    >
      <dl className="flex flex-col text-sm">
        {metrics && (
          <>
            <HealthRow label={t("agents.resolutionRate")}>
              {metrics.resolutionRate === null ? (
                noData
              ) : (
                <bdi>{`${Math.round(metrics.resolutionRate * 100)}%`}</bdi>
              )}
            </HealthRow>
            <HealthRow label={t("agents.avgLatency")}>
              {seconds(metrics.avgLatencyMs)}
            </HealthRow>
            <HealthRow label={t("agents.p95Latency")}>
              {seconds(metrics.p95LatencyMs)}
            </HealthRow>
            <HealthRow label={t("agents.totalCost")}>
              {metrics.totalAgentMessages ? (
                <bdi>${metrics.totalEstimatedCostUsd.toFixed(4)}</bdi>
              ) : (
                noData
              )}
            </HealthRow>
            <HealthRow label={t("agents.totalLeads")}>
              {metrics.totalConversations || metrics.totalLeads
                ? formatCount(metrics.totalLeads, i18n.language)
                : noData}
            </HealthRow>
          </>
        )}
        {version && (
          <>
            <HealthRow label={t("agents.modelLabel")}>
              <AnsweringModel
                orgId={orgId}
                stored={detail.activeModelName ?? version.modelName}
              />
            </HealthRow>
            <HealthRow label={t("agents.temperatureLabel")}>
              <bdi>{version.temperature}</bdi>
            </HealthRow>
            <HealthRow label={t("agents.health.slug")}>
              <bdi dir="ltr">{detail.agent.slug}</bdi>
            </HealthRow>
            {version.refusalPhrase && (
              <LongValue label={t("agents.refusalPhraseLabel")}>
                {version.refusalPhrase}
              </LongValue>
            )}
            {version.systemPrompt && (
              <LongValue label={t("agents.review.instructions")}>
                {version.systemPrompt}
              </LongValue>
            )}
          </>
        )}
      </dl>
    </Disclosure>
  );
}

/** A short name and a short value on one line, as tall as a link's row. */
function HealthRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-4 max-md:min-h-11">
      <dt className="text-muted-foreground min-w-0">{label}</dt>
      <dd className="min-w-0 text-end font-medium wrap-anywhere tabular-nums">
        {children}
      </dd>
    </div>
  );
}

/** Sentences an owner wrote: under their name, in their own direction. */
function LongValue({ label, children }: { label: string; children: string }) {
  return (
    <div className="flex flex-col gap-1 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd dir="auto" className="wrap-anywhere whitespace-pre-wrap">
        {children}
      </dd>
    </div>
  );
}

function HealthLink({
  href,
  label,
  className,
  children,
}: {
  href: string;
  /** Read aloud in place of a bare number. */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <TurboLink
      href={href}
      aria-label={label}
      className={cn(
        "focus-visible:outline-ring inline-flex min-h-9 items-center gap-1 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:min-h-11",
        className,
      )}
    >
      {children}
      <Icons.ChevronRight
        aria-hidden
        className="text-muted-foreground size-4 shrink-0 rtl:-scale-x-100"
      />
    </TurboLink>
  );
}

const Pending = () => <Skeleton className="h-4 w-14" />;
