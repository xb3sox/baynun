"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { formatCount } from "~/modules/overview/lib/format";

const inquirySchema = z.object({
  id: z.string(),
  sampleQuestion: z.string(),
  occurrenceCount: z.number(),
  lastSeenAt: z.string(),
});

const inquiriesResponseSchema = z.object({
  inquiries: z.array(inquirySchema),
});

type Inquiry = z.infer<typeof inquirySchema>;

/**
 * Issue #90: questions the agent could not answer, grouped by a normalised
 * question (most asked first). Answering one adds it as a Q&A source;
 * ignoring one hides it for good.
 */
export function UnansweredQueue({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const queryClient = useQueryClient();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";
  const queryKey = ["agent-inquiries", orgId, agentId, "open"];
  const base = inquiriesPath(orgId, agentId);

  const inquiriesQuery = useQuery({
    queryKey,
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const res = await fetch(inquiriesPath(orgId, agentId, "?status=open"), {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Failed to load inquiries (${res.status})`);
      return inquiriesResponseSchema.parse(await res.json());
    },
  });

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey }),
      queryClient.invalidateQueries({
        queryKey: ["agent-analytics", orgId, agentId],
      }),
      queryClient.invalidateQueries({ queryKey: ["sources", orgId, agentId] }),
    ]);

  const answerMutation = useMutation({
    mutationFn: async (input: { inquiryId: string; answer: string }) => {
      const res = await fetch(`${base}/${input.inquiryId}/resolve-qa`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ answer: input.answer }),
      });
      if (!res.ok) throw new Error(`Failed to answer (${res.status})`);
    },
    onSuccess: async () => {
      toast.add({ title: t("agents.unanswered.answered"), type: "success" });
      await refresh();
    },
    onError: () => {
      toast.add({ title: t("agents.unanswered.answerError"), type: "error" });
    },
  });

  const ignoreMutation = useMutation({
    mutationFn: async (inquiryId: string) => {
      const res = await fetch(`${base}/${inquiryId}/dismiss`, {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Failed to ignore (${res.status})`);
    },
    onSuccess: async () => {
      toast.add({ title: t("agents.unanswered.ignored"), type: "success" });
      await refresh();
    },
    onError: () => {
      toast.add({ title: t("agents.unanswered.ignoreError"), type: "error" });
    },
  });

  const inquiries = inquiriesQuery.data?.inquiries ?? [];
  const pendingId =
    (answerMutation.isPending && answerMutation.variables?.inquiryId) ||
    (ignoreMutation.isPending && ignoreMutation.variables) ||
    null;

  return (
    <section aria-labelledby="unanswered-title" className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 id="unanswered-title" className="text-lg font-semibold">
            {t("agents.unanswered.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t("agents.unanswered.description")}
          </p>
        </div>
        <Button
          variant="outline"
          className="w-full sm:w-auto"
          nativeButton={false}
          render={
            <Link
              href={pathsConfig.dashboard
                .organization(orgSlug)
                .agents.knowledge(agentId)}
            />
          }
        >
          <Icons.ArrowLeft aria-hidden className="rtl:rotate-180" />
          {t("agents.unanswered.back")}
        </Button>
      </div>

      {inquiriesQuery.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : inquiriesQuery.isError ? (
        <LoadErrorRow
          title={t("agents.unanswered.error")}
          retryLabel={t("agents.retry")}
          onRetry={() => void inquiriesQuery.refetch()}
        />
      ) : inquiries.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-lg border p-4 text-sm">
          {t("agents.unanswered.empty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {inquiries.map((inquiry) => (
            <InquiryItem
              key={inquiry.id}
              inquiry={inquiry}
              isPending={pendingId === inquiry.id}
              onAnswer={(answer) =>
                answerMutation.mutate({ inquiryId: inquiry.id, answer })
              }
              onIgnore={() => ignoreMutation.mutate(inquiry.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function inquiriesPath(orgId: string, agentId: string, suffix = "") {
  return `/api/organizations/${orgId}/agents/${agentId}/inquiries${suffix}`;
}

function InquiryItem({
  inquiry,
  isPending,
  onAnswer,
  onIgnore,
}: {
  inquiry: Inquiry;
  isPending: boolean;
  onAnswer: (answer: string) => void;
  onIgnore: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const [answer, setAnswer] = useState("");
  const answerId = `answer-${inquiry.id}`;
  const trimmed = answer.trim();

  return (
    <li className="bg-card flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 font-medium break-words">
          <bdi>{inquiry.sampleQuestion}</bdi>
        </p>
        <Badge variant="secondary" className="tabular-nums">
          {t("agents.unanswered.timesAsked", {
            count: inquiry.occurrenceCount,
            formatted: formatCount(inquiry.occurrenceCount, i18n.language),
          })}
        </Badge>
      </div>
      <p className="text-muted-foreground text-xs">
        {t("agents.unanswered.lastAsked")}{" "}
        <time dateTime={inquiry.lastSeenAt}>
          {formatRelativeTime(inquiry.lastSeenAt, i18n.language)}
        </time>
      </p>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!trimmed || isPending) return;
          onAnswer(trimmed);
        }}
      >
        <label htmlFor={answerId} className="text-sm font-medium">
          {t("agents.unanswered.answerLabel")}
        </label>
        <Textarea
          id={answerId}
          value={answer}
          maxLength={7500}
          placeholder={t("agents.unanswered.answerPlaceholder")}
          onChange={(event) => setAnswer(event.target.value)}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={!trimmed || isPending}>
            {t("agents.unanswered.answer")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={onIgnore}
          >
            {t("agents.unanswered.ignore")}
          </Button>
        </div>
      </form>
    </li>
  );
}
