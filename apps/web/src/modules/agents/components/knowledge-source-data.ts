"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { useReasonText } from "../hooks/use-reason-text";
import { ApiError } from "../lib/api-error";
import { nextPollDelay, processingKey } from "../lib/knowledge";
import {
  deleteSource,
  fetchSources,
  requestProcessing,
  setSourcePublished,
  sourcesKey,
  updateSourceSchedule,
} from "../lib/knowledge-api";
import { currentFlags, knowledgeHealthQuery } from "../lib/knowledge-health";

import type { SyncSchedule } from "../lib/knowledge";
import type { KnowledgeSource } from "../lib/knowledge-api";
import type { HealthAnswers } from "../lib/knowledge-state";

/**
 * The agent's sources. Asks again only while one is really processing, slower
 * each time; react-query pauses that while the browser tab is hidden.
 */
export function useSources(orgId: string, agentId: string) {
  const pollAttempt = useRef(0);
  const pollKey = useRef("");
  return useQuery({
    queryKey: sourcesKey(orgId, agentId),
    enabled: !!orgId && !!agentId,
    queryFn: () => fetchSources(orgId, agentId),
    retry: (count, error) =>
      !(error instanceof ApiError && error.status < 500) && count < 2,
    refetchInterval: (query) => {
      const key = processingKey(query.state.data);
      if (key !== pollKey.current) {
        pollKey.current = key;
        pollAttempt.current = 0;
      }
      const delay = nextPollDelay(query.state.data, pollAttempt.current);
      pollAttempt.current += 1;
      return delay;
    },
  });
}

/** What the health check says about each ready source, by its id. */
export function useHealth(
  orgId: string,
  agentId: string,
  sources: readonly KnowledgeSource[],
): HealthAnswers {
  const health = useQuery(knowledgeHealthQuery(orgId, agentId, sources));
  return {
    flags: currentFlags(health.data ?? { sources: [] }, sources),
    isChecking: health.isFetching,
  };
}

/** `GET /billing/entitlements`, only the part this page reads. */
const scheduleEntitlementSchema = z.object({
  limits: z.object({ allowScheduledResync: z.boolean().optional() }),
});

const entitlementsKey = (orgId: string) =>
  ["billing-entitlements", orgId, "schedule"] as const;

/**
 * Plan check for scheduled re-sync; the API enforces it too. Undefined until
 * it loads, and when it fails: a failed request says nothing about the plan.
 */
export function useCanSchedule(orgId: string): boolean | undefined {
  const entitlements = useQuery({
    queryKey: entitlementsKey(orgId),
    enabled: !!orgId,
    queryFn: async () => {
      const res = await fetch(
        `/api/billing/entitlements?referenceId=${encodeURIComponent(orgId)}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error(`Failed to load plan (${res.status})`);
      return scheduleEntitlementSchema.parse(await res.json());
    },
  });
  return entitlements.isSuccess
    ? entitlements.data.limits.allowScheduledResync === true
    : undefined;
}

/** What can be done to a source, and which sources it is being done to. */
export function useSourceActions(orgId: string, agentId: string) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const reasonText = useReasonText();
  const retrying = usePendingIds();
  const scheduling = usePendingIds();
  const publishing = usePendingIds();
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: sourcesKey(orgId, agentId) });

  const retry = useMutation({
    mutationFn: (source: KnowledgeSource) =>
      requestProcessing(orgId, agentId, source.id),
    onMutate: (source) => retrying.add(source.id),
    onSuccess: () =>
      toast.add({ title: t("agents.sources.list.retried"), type: "success" }),
    onError: (error) =>
      toast.add({
        title:
          error instanceof ApiError && error.status === 422
            ? [
                t("agents.sources.files.processFailed"),
                reasonText(error.message),
              ]
                .filter(Boolean)
                .join(" ")
            : errorText(error),
        type: "error",
      }),
    onSettled: async (_data, _error, source) => {
      await refresh();
      retrying.remove(source.id);
    },
  });

  const schedule = useMutation({
    mutationFn: ({
      source,
      syncSchedule,
    }: {
      source: KnowledgeSource;
      syncSchedule: SyncSchedule;
    }) => updateSourceSchedule(orgId, agentId, source.id, syncSchedule),
    onMutate: ({ source }) => scheduling.add(source.id),
    onSuccess: () =>
      toast.add({ title: t("agents.sources.schedule.saved"), type: "success" }),
    onError: async (error) => {
      toast.add({ title: errorText(error), type: "error" });
      // The plan changed since the page loaded: show the locked control.
      if (
        error instanceof ApiError &&
        error.code === "billing.scheduled_resync_required"
      ) {
        await queryClient.invalidateQueries({
          queryKey: entitlementsKey(orgId),
        });
      }
    },
    onSettled: async (_data, _error, { source }) => {
      await refresh();
      scheduling.remove(source.id);
    },
  });

  const publish = useMutation({
    mutationFn: ({
      source,
      published,
    }: {
      source: KnowledgeSource;
      published: boolean;
    }) => setSourcePublished(orgId, agentId, source.id, published),
    onMutate: ({ source }) => publishing.add(source.id),
    onSuccess: (_data, { published }) =>
      toast.add({
        title: published
          ? t("agents.sources.publish.publishedToast")
          : t("agents.sources.publish.unpublishedToast"),
        type: "success",
      }),
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
    onSettled: async (_data, _error, { source }) => {
      await refresh();
      publishing.remove(source.id);
    },
  });

  const remove = useMutation({
    mutationFn: (source: KnowledgeSource) =>
      deleteSource(orgId, agentId, source.id),
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async () => {
      toast.add({ title: t("agents.sources.delete.done"), type: "success" });
      await refresh();
    },
  });

  return {
    retry: (source: KnowledgeSource) => retry.mutate(source),
    schedule: (source: KnowledgeSource, syncSchedule: SyncSchedule) =>
      schedule.mutate({ source, syncSchedule }),
    publish: (source: KnowledgeSource, published: boolean) =>
      publish.mutate({ source, published }),
    remove,
    /** Why the last delete was refused, in plain words. */
    removeError: remove.error
      ? remove.error instanceof ApiError && remove.error.status === 409
        ? t("agents.sources.delete.busy")
        : errorText(remove.error)
      : null,
    retryingIds: retrying.ids,
    schedulingIds: scheduling.ids,
    publishingIds: publishing.ids,
  };
}

/** The ids a request is running for. */
function usePendingIds() {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  return {
    ids,
    add: (id: string) => setIds((current) => new Set(current).add(id)),
    remove: (id: string) =>
      setIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      }),
  };
}
