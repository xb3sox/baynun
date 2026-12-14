"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@workspace/ui-web/input-group";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { FilterChip } from "~/modules/common/layout/dashboard/filter-bar";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { useKnowledgeUploads } from "../hooks/use-knowledge-uploads";
import { useReasonText } from "../hooks/use-reason-text";
import { useWebsiteReader } from "../hooks/use-website-reader";
import { ApiError } from "../lib/api-error";
import {
  filterSources,
  isolate,
  nextPollDelay,
  parseAddParam,
  processingKey,
  SOURCE_KINDS,
  SOURCE_TABS,
} from "../lib/knowledge";
import {
  deleteSource,
  fetchSources,
  requestProcessing,
  sourcesKey,
  setSourcePublished,
  updateSourceSchedule,
} from "../lib/knowledge-api";
import { isActive } from "../lib/upload-queue";
import { AgentEmptyState } from "./agent-empty-state";
import { KnowledgeAddSheet } from "./knowledge-add-sheet";
import { KnowledgeConnectorsPanel } from "./knowledge-connectors-panel";
import { KnowledgeHealthPanel } from "./knowledge-health-panel";
import { KnowledgeQaEditSheet } from "./knowledge-qa-edit-sheet";
import {
  DeleteSourceDialog,
  KnowledgeSourceList,
} from "./knowledge-source-list";

import type {
  SourceKindFilter,
  SourceTab,
  SyncSchedule,
} from "../lib/knowledge";
import type { KnowledgeSource } from "../lib/knowledge-api";

/** `GET /billing/entitlements`, only the part this page reads. */
const scheduleEntitlementSchema = z.object({
  limits: z.object({ allowScheduledResync: z.boolean().optional() }),
});

/**
 * The agent's knowledge: the sources it answers from, and one sheet to add
 * more (website, files, text, Q&A). `?add=files` opens the sheet on a tab, so
 * the overview card and the create flow can link straight to it.
 */
export function KnowledgeView({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const reasonText = useReasonText();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const orgId = activeOrganization?.id ?? "";

  const addParam = parseAddParam(searchParams.get("add"));
  const [lastTab, setLastTab] = useState<SourceTab>(SOURCE_TABS[0]);
  const tab = addParam ?? lastTab;
  const open = addParam !== null;
  const headerButton = useRef<HTMLButtonElement>(null);
  const returnFocusTo = useRef<HTMLElement | null>(null);

  const openSheet = (next: SourceTab, trigger?: HTMLElement | null) => {
    returnFocusTo.current = trigger ?? headerButton.current;
    setLastTab(next);
    router.replace(`${pathname}?add=${next}`, { scroll: false });
  };
  const closeSheet = () => router.replace(pathname, { scroll: false });
  // A deep link has no trigger: focus goes back to the page's own button.
  useEffect(() => {
    if (open && !returnFocusTo.current) {
      returnFocusTo.current = headerButton.current;
    }
  }, [open]);

  const reader = useWebsiteReader(orgId, agentId);
  const uploads = useKnowledgeUploads(orgId, agentId);

  // Polls only while a source is really processing, slower each time, and
  // react-query pauses it while the tab is hidden.
  const pollAttempt = useRef(0);
  const pollKey = useRef("");
  const sourcesQuery = useQuery({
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

  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());
  const retry = useMutation({
    mutationFn: (source: KnowledgeSource) =>
      requestProcessing(orgId, agentId, source.id),
    onMutate: (source) => setRetrying((ids) => new Set(ids).add(source.id)),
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
      await queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
      setRetrying((ids) => {
        const next = new Set(ids);
        next.delete(source.id);
        return next;
      });
    },
  });

  // Plan check for scheduled re-sync; the API enforces it too. Until it loads,
  // or when it fails, the schedule control stays disabled with no upgrade
  // hint: a failed request says nothing about the plan.
  const entitlementsKey = ["billing-entitlements", orgId, "schedule"] as const;
  const entitlements = useQuery({
    queryKey: entitlementsKey,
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
  const canSchedule = entitlements.isSuccess
    ? entitlements.data.limits.allowScheduledResync === true
    : undefined;

  const [savingSchedule, setSavingSchedule] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const schedule = useMutation({
    mutationFn: ({
      source,
      syncSchedule,
    }: {
      source: KnowledgeSource;
      syncSchedule: SyncSchedule;
    }) => updateSourceSchedule(orgId, agentId, source.id, syncSchedule),
    onMutate: ({ source }) =>
      setSavingSchedule((ids) => new Set(ids).add(source.id)),
    onSuccess: () =>
      toast.add({ title: t("agents.sources.schedule.saved"), type: "success" }),
    onError: async (error) => {
      toast.add({ title: errorText(error), type: "error" });
      // The plan changed since the page loaded: show the locked control.
      if (
        error instanceof ApiError &&
        error.code === "billing.scheduled_resync_required"
      ) {
        await queryClient.invalidateQueries({ queryKey: entitlementsKey });
      }
    },
    onSettled: async (_data, _error, { source }) => {
      await queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
      setSavingSchedule((ids) => {
        const next = new Set(ids);
        next.delete(source.id);
        return next;
      });
    },
  });

  const [publishing, setPublishing] = useState<ReadonlySet<string>>(new Set());
  const publish = useMutation({
    mutationFn: ({
      source,
      published,
    }: {
      source: KnowledgeSource;
      published: boolean;
    }) => setSourcePublished(orgId, agentId, source.id, published),
    onMutate: ({ source }) =>
      setPublishing((ids) => new Set(ids).add(source.id)),
    onSuccess: (_data, { published }) =>
      toast.add({
        title: published
          ? t("agents.sources.publish.publishedToast")
          : t("agents.sources.publish.unpublishedToast"),
        type: "success",
      }),
    onError: (error) => toast.add({ title: errorText(error), type: "error" }),
    onSettled: async (_data, _error, { source }) => {
      await queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
      setPublishing((ids) => {
        const next = new Set(ids);
        next.delete(source.id);
        return next;
      });
    },
  });

  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<SourceKindFilter>("all");
  const [editing, setEditing] = useState<KnowledgeSource | null>(null);
  const [pendingDelete, setPendingDelete] = useState<KnowledgeSource | null>(
    null,
  );
  const remove = useMutation({
    mutationFn: (source: KnowledgeSource) =>
      deleteSource(orgId, agentId, source.id),
    onSuccess: async () => {
      toast.add({ title: t("agents.sources.delete.done"), type: "success" });
      setPendingDelete(null);
      await queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
    },
    onError: (error) => {
      setPendingDelete(null);
      toast.add({
        title:
          error instanceof ApiError && error.status === 409
            ? t("agents.sources.delete.busy")
            : errorText(error),
        type: "error",
      });
    },
  });

  // A reading that finishes while the sheet is closed would otherwise be silent.
  const crawlStatus = reader.crawl.status;
  const previousCrawlStatus = useRef(crawlStatus);
  useEffect(() => {
    const before = previousCrawlStatus.current;
    previousCrawlStatus.current = crawlStatus;
    if (open || before === crawlStatus) return;
    if (crawlStatus === "done") {
      toast.add({
        title: t("agents.sources.website.toastDone"),
        type: "success",
      });
    } else if (crawlStatus === "failed") {
      toast.add({
        title: t("agents.sources.website.toastFailed"),
        type: "error",
      });
    }
  }, [crawlStatus, open, t]);

  if (!orgId || sourcesQuery.isLoading) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  const sources = sourcesQuery.data ?? [];
  const visibleSources = filterSources(sources, {
    query: search,
    kind: kindFilter,
  });
  const busyUploads = uploads.items.filter(isActive).length;
  const failedUploads = uploads.items.filter(
    (item) => item.stage === "failed",
  ).length;
  const reading =
    reader.crawl.status === "queued" || reader.crawl.status === "reading";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 className="font-heading text-lg font-semibold">
            {t("agents.sources.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t("agents.sources.description")}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            variant="outline"
            className="w-full sm:w-auto"
            nativeButton={false}
            render={
              <Link
                href={pathsConfig.dashboard
                  .organization(activeOrganization?.slug ?? "")
                  .agents.unanswered(agentId)}
              />
            }
          >
            <Icons.MessageCircleQuestion aria-hidden />
            {t("agents.unanswered.open")}
          </Button>
          <Button
            ref={headerButton}
            className="w-full sm:w-auto"
            onClick={(event) => openSheet(tab, event.currentTarget)}
          >
            <Icons.Plus />
            {t("agents.addSources")}
          </Button>
        </div>
      </div>

      <KnowledgeHealthPanel orgId={orgId} agentId={agentId} sources={sources} />

      {orgId ? (
        <KnowledgeConnectorsPanel orgId={orgId} agentId={agentId} />
      ) : null}

      {(reading || busyUploads > 0 || failedUploads > 0) && (
        <div role="status" aria-live="polite" className="flex flex-col gap-2">
          {reading && (
            <div className="bg-card flex items-center gap-3 rounded-lg border px-4 py-3 text-sm">
              <Spinner aria-hidden className="text-primary shrink-0" />
              <span className="min-w-0 break-words">
                {t("agents.sources.website.reading", {
                  host: reader.url ? isolate(new URL(reader.url).hostname) : "",
                })}
              </span>
            </div>
          )}
          {busyUploads > 0 && (
            <div className="bg-card flex items-center gap-3 rounded-lg border px-4 py-3 text-sm">
              <Spinner aria-hidden className="text-primary shrink-0" />
              <span>
                {t("agents.sources.files.working", { count: busyUploads })}
              </span>
            </div>
          )}
          {failedUploads > 0 && (
            <Alert variant="destructive">
              <Icons.TriangleAlert />
              <AlertTitle className="line-clamp-none">
                {t("agents.sources.files.someFailed", {
                  count: failedUploads,
                })}
              </AlertTitle>
              <AlertDescription>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={(event) => openSheet("files", event.currentTarget)}
                >
                  {t("agents.sources.files.review")}
                </Button>
              </AlertDescription>
            </Alert>
          )}
        </div>
      )}

      {sourcesQuery.isError ? (
        <Alert variant="destructive">
          <Icons.TriangleAlert />
          <AlertTitle className="line-clamp-none">
            {t("agents.knowledgeLoadError")}
          </AlertTitle>
          <AlertDescription>
            <p>{t("loadError.fix")}</p>
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() => void sourcesQuery.refetch()}
            >
              {t("agents.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : sources.length === 0 ? (
        <AgentEmptyState
          icon={<Icons.BookOpen />}
          title={t("agents.knowledgeEmptyTitle")}
          description={t("agents.sources.empty.description")}
        >
          <Button
            onClick={(event) => openSheet("website", event.currentTarget)}
          >
            <Icons.Plus />
            {t("agents.addSources")}
          </Button>
        </AgentEmptyState>
      ) : (
        <div className="flex flex-col gap-3">
          <SourceFilters
            search={search}
            kind={kindFilter}
            onSearchChange={setSearch}
            onKindChange={setKindFilter}
          />
          {visibleSources.length === 0 ? (
            <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-4">
              <p className="text-muted-foreground text-sm">
                {t("agents.sources.filter.noMatch")}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setSearch("");
                  setKindFilter("all");
                }}
              >
                {t("agents.sources.filter.clear")}
              </Button>
            </div>
          ) : (
            <KnowledgeSourceList
              sources={visibleSources}
              now={sourcesQuery.dataUpdatedAt}
              retryingIds={retrying}
              canSchedule={canSchedule}
              savingScheduleIds={savingSchedule}
              onScheduleChange={(source, syncSchedule) =>
                schedule.mutate({ source, syncSchedule })
              }
              publishingIds={publishing}
              onPublishChange={(source, published) =>
                publish.mutate({ source, published })
              }
              onRetry={(source) => retry.mutate(source)}
              onEdit={setEditing}
              onDelete={setPendingDelete}
            />
          )}
        </div>
      )}

      <KnowledgeAddSheet
        open={open}
        onOpenChange={(next) => (next ? openSheet(tab) : closeSheet())}
        tab={tab}
        onTabChange={(next) => openSheet(next, returnFocusTo.current)}
        orgId={orgId}
        agentId={agentId}
        sources={sources}
        reader={reader}
        uploads={uploads}
        returnFocusTo={returnFocusTo}
      />
      <KnowledgeQaEditSheet
        orgId={orgId}
        agentId={agentId}
        source={editing}
        onClose={() => setEditing(null)}
      />
      <DeleteSourceDialog
        source={pendingDelete}
        pending={remove.isPending}
        onConfirm={(source) => remove.mutate(source)}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}

/** Search by name and narrow by type; both stay on this page only. */
function SourceFilters({
  search,
  kind,
  onSearchChange,
  onKindChange,
}: {
  search: string;
  kind: SourceKindFilter;
  onSearchChange: (value: string) => void;
  onKindChange: (value: SourceKindFilter) => void;
}) {
  const { t } = useTranslation("dashboard");
  const items: { value: SourceKindFilter; label: string }[] = [
    { value: "all", label: t("agents.sources.filter.all") },
    ...SOURCE_KINDS.map((value) => ({
      value,
      label: t(`agents.sources.kind.${value}`),
    })),
  ];
  return (
    <div className="flex flex-col gap-3">
      <InputGroup className="sm:max-w-sm">
        <InputGroupAddon>
          <Icons.Search aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          value={search}
          aria-label={t("agents.sources.filter.searchLabel")}
          placeholder={t("agents.sources.filter.searchPlaceholder")}
          onChange={(event) => onSearchChange(event.target.value)}
        />
      </InputGroup>
      {/* The #287 filter bar: one chip row that scrolls inline, with a fade
          at the inline end so a clipped chip reads as "scroll for more". */}
      <div
        role="toolbar"
        aria-label={t("agents.sources.filter.typeLabel")}
        className="no-scrollbar -mx-1 flex items-center gap-1.5 overflow-x-auto ps-1 pe-8 pb-0.5 ltr:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] rtl:[mask-image:linear-gradient(to_left,black_calc(100%-2rem),transparent)]"
      >
        {items.map((item) => (
          <FilterChip
            key={item.value}
            active={kind === item.value}
            onClick={() => onKindChange(item.value)}
          >
            {item.label}
          </FilterChip>
        ))}
      </div>
    </div>
  );
}
