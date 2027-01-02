"use client";

import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { Bone } from "~/modules/common/states/skeletons";
import { neverLoaded } from "~/modules/inbox/lib/api";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { checkPermission } from "~/modules/organization/hooks/use-permission";

import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { useKnowledgeUploads } from "../hooks/use-knowledge-uploads";
import { useWebsiteReader } from "../hooks/use-website-reader";
import {
  findDuplicateWebsite,
  isolate,
  SOURCE_TABS,
  sourceTitle,
} from "../lib/knowledge";
import { describeSource, filterRows } from "../lib/knowledge-state";
import { hasSeasonPack, RAMADAN_EID_PACK } from "../lib/season-pack";
import { KnowledgeAddSheet } from "./knowledge-add-sheet";
import {
  ConnectedApps,
  ConnectorAddRows,
  useConnectedToast,
} from "./knowledge-apps";
import { useConnectorImport } from "./knowledge-import-dialog";
import {
  isReading,
  KnowledgeNotices,
  UnansweredLine,
  useFinishedToasts,
} from "./knowledge-notices";
import { closePanel, useKnowledgePanel } from "./knowledge-panel";
import { KnowledgeQaEditSheet } from "./knowledge-qa-edit-sheet";
import { KnowledgeSkeleton } from "./knowledge-skeleton";
import {
  useCanSchedule,
  useHealth,
  useSourceActions,
  useSources,
} from "./knowledge-source-data";
import { KnowledgeSourceList, sourceRowId } from "./knowledge-source-list";
import { KnowledgeSourceSheet } from "./knowledge-source-sheet";
import { KnowledgeToolbar } from "./knowledge-toolbar";

import type { KnowledgeSource } from "../lib/knowledge-api";
import type { SourceState } from "../lib/knowledge-state";
import type { FilterValue } from "@workspace/ui-web/filter-menu";

/** Never everything at once: this many rows, and as many more on request. */
const PAGE_SIZE = 20;

/** What waits for a person: the notice counts both, and shows both. */
const NEEDS_A_PERSON: readonly SourceState[] = ["attention", "failed"];

/**
 * The agent's knowledge: the sources it answers from, one sheet per source,
 * and one sheet to add more. `?add=files` opens the adding on a tab and
 * `?source=…` opens a source, so both can be linked and Back closes them.
 */
export function KnowledgeView({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const organization = useActiveOrganization();
  const { activeOrganization } = organization;
  const orgId = activeOrganization?.id ?? "";
  const paths = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  );
  const may = (action: "create" | "sync" | "delete") =>
    checkPermission(organization, { knowledge: [action] }).allowed;
  const rights = {
    canAdd: may("create"),
    canSync: may("sync"),
    canDelete: may("delete"),
  };
  const uiLanguage = i18n.language === "ar" ? "ar" : "en";
  const { detail, publishWaiting, openTest } = useAgentWorkspace();

  const panel = useKnowledgePanel();
  const isAdding = panel.add !== null && rights.canAdd;
  const addButton = useRef<HTMLButtonElement>(null);
  const reader = useWebsiteReader(orgId, agentId);
  const uploads = useKnowledgeUploads(orgId, agentId);
  const imports = useConnectorImport(orgId, agentId);
  const query = useSources(orgId, agentId);
  const sources = query.data ?? [];
  const health = useHealth(orgId, agentId, sources);
  const actions = useSourceActions(orgId, agentId);
  const canSchedule = useCanSchedule(orgId);

  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<FilterValue>({});
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [editing, setEditing] = useState<KnowledgeSource | null>(null);
  const [deleting, setDeleting] = useState<{
    source: KnowledgeSource;
    /** Asked from the source's own sheet: the question sits over it. */
    isInSheet: boolean;
  } | null>(null);
  const [isAskingDelete, setIsAskingDelete] = useState(false);
  const [deletedId, setDeletedId] = useState<string | null>(null);

  useConnectedToast();
  useFinishedToasts({ isAdding, reader, uploads, onTest: openTest });

  // The list learns of a source when its work ends. When the sheet closes, or
  // a file has just arrived, it asks at once: the row then shows the progress.
  const { refetch } = query;
  const isWebsiteOnItsWay = isReading(reader) && !isAdding;
  const arrived = uploads.items.filter(
    (item) => item.stage === "processing",
  ).length;
  useEffect(() => {
    if (isWebsiteOnItsWay || arrived > 0) void refetch();
  }, [isWebsiteOnItsWay, arrived, refetch]);

  // A source that is gone, or never was, leaves the address with its sheet.
  const isGone =
    panel.source !== null &&
    query.isSuccess &&
    !query.isFetching &&
    !sources.some((source) => source.id === panel.source);
  useEffect(() => {
    if (isGone) closePanel();
  }, [isGone]);

  // Its row is gone, so the focus goes to the page's own button: once the
  // list shows it, because with the last source that is another button.
  const goneId = sources.some((source) => source.id === deletedId)
    ? null
    : deletedId;
  useEffect(() => {
    if (goneId) addButton.current?.focus();
  }, [goneId]);

  // The row whose sheet was open last: the focus goes back to it.
  const lastRow = useRef<string | null>(null);
  useEffect(() => {
    if (panel.source) lastRow.current = panel.source;
  }, [panel.source]);
  // Unless another sheet takes its place: then the focus is in that one.
  const backToRow = () =>
    isAdding || editing
      ? false
      : (document.getElementById(sourceRowId(lastRow.current ?? "")) ??
        addButton.current);

  const isFailed = neverLoaded(query);
  if (!orgId || (!query.data && !isFailed)) return <KnowledgeSkeleton />;

  const rows = sources.map((source) => ({
    source,
    description: describeSource(source, {
      now: query.dataUpdatedAt,
      isRetrying: actions.retryingIds.has(source.id),
      health,
      rights,
    }),
  }));
  const [origin] = filters.origin ?? [];
  const states = filters.state ?? [];
  const matching = filterRows(rows, { query: search, origin, states });
  const flagged = rows.filter(({ description }) =>
    NEEDS_A_PERSON.some((state) => state === description.state),
  );
  const flaggedStates = NEEDS_A_PERSON.filter((state) =>
    flagged.some((row) => row.description.state === state),
  );
  // When every source has it, or only those are shown, each row says it.
  const isFlagSaid =
    flagged.length === rows.length ||
    flaggedStates.every((state) => states.includes(state));
  const flaggedCount = (state: SourceState) =>
    isFlagSaid
      ? 0
      : flagged.filter((row) => row.description.state === state).length;
  const openRow = rows.find((row) => row.source.id === panel.source) ?? null;
  const isPackAdded = hasSeasonPack(RAMADAN_EID_PACK, sources);
  const clearFilters = () => {
    setSearch("");
    setFilters({});
  };

  const askToDelete = (source: KnowledgeSource) => {
    actions.remove.reset();
    setDeleting({ source, isInSheet: openRow !== null });
    setIsAskingDelete(true);
  };
  const edit = (source: KnowledgeSource) => {
    lastRow.current = source.id;
    closePanel();
    setEditing(source);
  };
  const deleteDialog = (
    <ConfirmDialog
      open={isAskingDelete}
      onOpenChange={setIsAskingDelete}
      title={t("agents.sources.delete.title")}
      description={`${isolate(deleting ? sourceTitle(deleting.source) : "")}\n${t("agents.sources.delete.description")}`}
      confirmLabel={t("agents.sources.delete.confirm")}
      destructive
      keepOpen
      pending={actions.remove.isPending}
      error={actions.removeError}
      onConfirm={() => {
        if (!deleting) return;
        const { source } = deleting;
        actions.remove.mutate(source, {
          onSuccess: () => {
            setIsAskingDelete(false);
            closePanel();
            setDeletedId(source.id);
          },
        });
      }}
    />
  );

  // One button, on the toolbar or in the empty state: the sheets hand the
  // focus back to it. Beside the search on a phone it is only its icon.
  const addSources = (isCompact: boolean) =>
    organization.isMemberLoading ? (
      <Bone
        className={cn(
          "h-9 w-32 rounded-md max-md:h-11",
          isCompact && "max-md:w-11",
        )}
      />
    ) : rights.canAdd ? (
      <Button
        ref={addButton}
        variant={publishWaiting ? "outline" : "default"}
        className={isCompact ? "max-md:size-11 max-md:p-0" : undefined}
        onClick={() =>
          panel.open({
            add:
              panel.lastTab === "pack" && isPackAdded
                ? SOURCE_TABS[0]
                : panel.lastTab,
          })
        }
      >
        <Icons.Plus aria-hidden />
        <span className={isCompact ? "max-md:sr-only" : undefined}>
          {t("agents.addSources")}
        </span>
      </Button>
    ) : null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {sources.length > 0 ? (
        <>
          <h2 className="sr-only">{t("agents.sources.list.label")}</h2>
          <KnowledgeToolbar
            sources={sources}
            matchCount={matching.length}
            search={search}
            onSearchChange={setSearch}
            filters={filters}
            onFiltersChange={setFilters}
            onClear={clearFilters}
          >
            {addSources(true)}
          </KnowledgeToolbar>
        </>
      ) : null}

      <KnowledgeNotices
        attentionCount={flaggedCount("attention")}
        failedCount={flaggedCount("failed")}
        onShowAttention={() => {
          const [first, ...others] = flagged;
          if (first && others.length === 0) {
            panel.open({ source: first.source.id });
            return;
          }
          setSearch("");
          setFilters({ state: flaggedStates });
        }}
        readingUrl={
          isWebsiteOnItsWay &&
          reader.url &&
          !findDuplicateWebsite(sources, reader.url)
            ? reader.url
            : null
        }
        uploads={uploads}
        onReviewUploads={() => panel.open({ add: "files" })}
      >
        {/* The first source comes first; the page list has the number too. */}
        {sources.length > 0 || isFailed ? (
          <UnansweredLine
            orgId={orgId}
            agentId={agentId}
            href={paths.agents.unanswered(agentId)}
          />
        ) : null}
      </KnowledgeNotices>

      {isFailed ? (
        <ErrorRetry
          title={t("agents.knowledgeLoadError")}
          description={t("loadError.fix")}
          retryLabel={t("records.retry")}
          onRetry={() => query.refetch()}
        />
      ) : sources.length === 0 ? (
        <EmptyState
          icon={<Icons.BookOpen />}
          title={t("agents.knowledgeEmptyTitle")}
          description={
            rights.canAdd
              ? t("agents.sources.empty.description")
              : t("agents.sources.list.admin")
          }
        >
          {addSources(false)}
        </EmptyState>
      ) : matching.length === 0 ? (
        <EmptyState
          icon={<Icons.Search />}
          title={t("agents.sources.filter.noMatch")}
        >
          <Button variant="outline" onClick={clearFilters}>
            {t("records.clearFilters")}
          </Button>
        </EmptyState>
      ) : (
        <>
          <KnowledgeSourceList
            rows={matching.slice(0, limit)}
            onOpen={(source) => panel.open({ source: source.id })}
            onRetry={actions.retry}
            onPasteText={
              rights.canAdd ? () => panel.open({ add: "text" }) : undefined
            }
            onEdit={edit}
            onDelete={askToDelete}
          />
          {matching.length > limit ? (
            <Button
              variant="outline"
              className="self-center"
              onClick={() => setLimit(limit + PAGE_SIZE)}
            >
              {t("records.loadMore")}
            </Button>
          ) : null}
        </>
      )}

      {rights.canAdd ? (
        <>
          <ConnectedApps
            orgId={orgId}
            agentId={agentId}
            onChoose={imports.choose}
            choosing={imports.choosing}
          />
          <KnowledgeAddSheet
            open={isAdding}
            onOpenChange={(open) => !open && closePanel()}
            tabs={SOURCE_TABS.filter(
              (tab) =>
                tab !== "pack" || !isPackAdded || panel.lastTab === "pack",
            )}
            tab={panel.lastTab}
            onTabChange={(tab) => panel.replace({ add: tab })}
            orgId={orgId}
            agentId={agentId}
            language={detail?.language ?? uiLanguage}
            sources={sources}
            reader={reader}
            uploads={uploads}
            apps={
              <ConnectorAddRows
                orgId={orgId}
                integrationsHref={paths.settings.integrations}
                // Google Picker cannot sit over a sheet: this one goes first.
                onChoose={(connector) => {
                  closePanel();
                  imports.choose(connector);
                }}
                choosing={imports.choosing}
              />
            }
            onTest={openTest}
            finalFocus={() => addButton.current}
          />
          <KnowledgeQaEditSheet
            orgId={orgId}
            agentId={agentId}
            source={editing}
            onClose={() => setEditing(null)}
            onTest={openTest}
            finalFocus={backToRow}
          />
          {imports.dialog}
        </>
      ) : null}
      <KnowledgeSourceSheet
        row={openRow}
        rights={rights}
        canSchedule={canSchedule}
        billingHref={paths.settings.billing}
        workspaceSlug={activeOrganization?.slug}
        isSavingSchedule={
          openRow !== null && actions.schedulingIds.has(openRow.source.id)
        }
        isPublishing={
          openRow !== null && actions.publishingIds.has(openRow.source.id)
        }
        onScheduleChange={actions.schedule}
        onPublishChange={actions.publish}
        onRetry={actions.retry}
        onEdit={edit}
        onDelete={askToDelete}
        onAdd={(add) => panel.open({ add })}
        onOpenOther={(source) => panel.open({ source })}
        onClose={closePanel}
        finalFocus={backToRow}
      >
        {deleting?.isInSheet ? deleteDialog : null}
      </KnowledgeSourceSheet>
      {deleting?.isInSheet ? null : deleteDialog}
    </div>
  );
}
