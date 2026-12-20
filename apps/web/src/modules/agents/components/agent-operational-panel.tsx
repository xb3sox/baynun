"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Input } from "@workspace/ui-web/input";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { formatCount } from "~/modules/overview/lib/format";

const analyticsResponseSchema = z.object({
  analytics: z.object({
    totalConversations: z.number(),
    resolvedConversations: z.number(),
    escalatedConversations: z.number(),
    resolutionRate: z.number().nullable(),
    escalationRate: z.number(),
    totalAgentMessages: z.number(),
    refusalCount: z.number(),
    avgLatencyMs: z.number(),
    p95LatencyMs: z.number(),
    totalPromptTokens: z.number(),
    totalCompletionTokens: z.number(),
    totalEstimatedCostUsd: z.number(),
    totalLeads: z.number(),
    feedback: z.object({
      thumbsUp: z.number(),
      thumbsDown: z.number(),
      satisfactionRate: z.number().nullable(),
    }),
    openInquiries: z.number(),
  }),
});

const inquiriesResponseSchema = z.object({
  inquiries: z.array(
    z.object({
      id: z.string(),
      sampleQuestion: z.string(),
      occurrenceCount: z.number(),
      status: z.string(),
      lastSeenAt: z.string(),
    }),
  ),
});

/** The agent's analytics; the overview's health row and Advanced share it. */
export function agentAnalyticsQuery(orgId: string, agentId: string) {
  return {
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
  };
}

/** Engineering numbers, shown only under the overview's Advanced section. */
export function AgentTechnicalMetrics({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const analyticsQuery = useQuery(agentAnalyticsQuery(orgId, agentId));
  const metrics = analyticsQuery.data?.analytics;
  const noData = t("home.metrics.noData");

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold">{t("agents.analyticsTitle")}</h3>
      {analyticsQuery.isPending ? (
        <Skeleton className="h-20 w-full" />
      ) : analyticsQuery.isError ? (
        <LoadErrorRow
          title={t("agents.analyticsError")}
          retryLabel={t("agents.retry")}
          onRetry={() => void analyticsQuery.refetch()}
        />
      ) : metrics ? (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="bg-muted/60 rounded-lg p-3">
            <dt className="text-muted-foreground text-xs">
              {t("agents.resolutionRate")}
            </dt>
            <dd className="text-sm font-semibold tabular-nums">
              {metrics.resolutionRate !== null
                ? `${Math.round(metrics.resolutionRate * 100)}%`
                : noData}
            </dd>
          </div>
          <div className="bg-muted/60 rounded-lg p-3">
            <dt className="text-muted-foreground text-xs">
              {t("agents.avgLatency")} / {t("agents.p95Latency")}
            </dt>
            <dd className="text-sm font-semibold tabular-nums">
              {metrics.avgLatencyMs || metrics.p95LatencyMs ? (
                <bdi>{`${metrics.avgLatencyMs}ms / ${metrics.p95LatencyMs}ms`}</bdi>
              ) : (
                noData
              )}
            </dd>
          </div>
          <div className="bg-muted/60 rounded-lg p-3">
            <dt className="text-muted-foreground text-xs">
              {t("agents.totalCost")}
            </dt>
            <dd className="text-sm font-semibold tabular-nums">
              {metrics.totalAgentMessages ? (
                <bdi>${metrics.totalEstimatedCostUsd.toFixed(4)}</bdi>
              ) : (
                noData
              )}
            </dd>
          </div>
          <div className="bg-muted/60 rounded-lg p-3">
            <dt className="text-muted-foreground text-xs">
              {t("agents.totalLeads")}
            </dt>
            <dd className="text-sm font-semibold tabular-nums">
              {metrics.totalConversations || metrics.totalLeads ? (
                <bdi>{metrics.totalLeads}</bdi>
              ) : (
                noData
              )}
            </dd>
          </div>
        </dl>
      ) : null}
    </div>
  );
}

/** Open questions the agent could not answer, each answerable inline. */
export function AgentUnansweredInquiries({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const queryClient = useQueryClient();
  const orgId = activeOrganization?.id ?? "";
  const [answersById, setAnswersById] = useState<Record<string, string>>({});

  const inquiriesQuery = useQuery({
    queryKey: ["agent-inquiries", orgId, agentId, "open"],
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agentId}/inquiries?status=open`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error(`Failed to load inquiries (${res.status})`);
      return inquiriesResponseSchema.parse(await res.json());
    },
  });

  const resolveInquiryMutation = useMutation({
    mutationFn: async (input: { inquiryId: string; answer: string }) => {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agentId}/inquiries/${input.inquiryId}/resolve-qa`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ answer: input.answer }),
        },
      );
      if (!res.ok) {
        throw new Error(`Failed to resolve inquiry (${res.status})`);
      }
      return res.json();
    },
    onSuccess: async (_data, vars) => {
      toast.add({ title: t("agents.inquiryResolved"), type: "success" });
      setAnswersById((prev) => {
        const next = { ...prev };
        delete next[vars.inquiryId];
        return next;
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["agent-inquiries", orgId, agentId, "open"],
        }),
        queryClient.invalidateQueries({
          queryKey: ["agent-analytics", orgId, agentId],
        }),
        queryClient.invalidateQueries({
          queryKey: ["sources", orgId, agentId],
        }),
      ]);
    },
    onError: () => {
      toast.add({ title: t("agents.inquiryResolveError"), type: "error" });
    },
  });

  const openInquiries = inquiriesQuery.data?.inquiries ?? [];

  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-heading text-lg font-semibold">
        {t("agents.inquiriesTitle")}
      </h2>
      {inquiriesQuery.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : inquiriesQuery.isError ? (
        <LoadErrorRow
          title={t("agents.inquiriesError")}
          retryLabel={t("agents.retry")}
          onRetry={() => void inquiriesQuery.refetch()}
        />
      ) : openInquiries.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("agents.inquiriesEmpty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {openInquiries.map((inq) => {
            const draftAnswer = answersById[inq.id] ?? "";
            const isRowPending =
              resolveInquiryMutation.isPending &&
              resolveInquiryMutation.variables?.inquiryId === inq.id;
            return (
              <li
                key={inq.id}
                className="bg-muted/60 flex flex-col gap-3 rounded-xl p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 font-medium break-words">
                    <bdi dir="auto">{inq.sampleQuestion}</bdi>
                  </p>
                  <Badge variant="secondary" className="tabular-nums">
                    {t("agents.unanswered.timesAsked", {
                      count: inq.occurrenceCount,
                      formatted: formatCount(
                        inq.occurrenceCount,
                        i18n.language,
                      ),
                    })}
                  </Badge>
                </div>
                <form
                  className="flex flex-col gap-2 sm:flex-row"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const trimmed = draftAnswer.trim();
                    if (!trimmed || isRowPending) return;
                    resolveInquiryMutation.mutate({
                      inquiryId: inq.id,
                      answer: trimmed,
                    });
                  }}
                >
                  <Input
                    value={draftAnswer}
                    aria-label={inq.sampleQuestion}
                    placeholder={t("agents.answerPlaceholder")}
                    className="bg-card"
                    onChange={(event) => {
                      const value = event.target.value;
                      setAnswersById((prev) => ({
                        ...prev,
                        [inq.id]: value,
                      }));
                    }}
                  />
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={!draftAnswer.trim() || isRowPending}
                    className="shrink-0"
                  >
                    {t("agents.resolveToQa")}
                  </Button>
                </form>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
