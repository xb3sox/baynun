"use client";

import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { useMediaQuery } from "@workspace/ui-web";
import { Button } from "@workspace/ui-web/button";
import { Count } from "@workspace/ui-web/count";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { errorKeyOf } from "~/modules/common/records/errors";
import { SetUpAgentLink } from "~/modules/common/records/set-up-agent-link";
import { useSelectedParam } from "~/modules/common/records/use-selected-param";
import { useAgents } from "~/modules/common/records/use-workspace-lookups";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { leads } from "../lib/api";
import { useLeadList } from "../lib/use-lead-list";
import { LeadSheet } from "./lead-sheet";
import { LeadsList, LeadsListSkeleton } from "./leads-list";
import {
  LEADS_HEADER_CLASS,
  LeadsSkeleton,
  ToolbarSkeleton,
} from "./leads-skeleton";
import { LeadsToolbar } from "./leads-toolbar";
import { LoadMore } from "./load-more";

export function LeadsView() {
  const { activeOrganization } = useActiveOrganization();
  if (!activeOrganization) return <LeadsSkeleton />;
  return (
    <Leads
      key={activeOrganization.id}
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
    />
  );
}

function Leads({
  organizationId,
  organizationSlug,
}: {
  organizationId: string;
  organizationSlug: string;
}) {
  const { t } = useTranslation("dashboard");
  const selection = useSelectedParam("lead");
  const list = useLeadList(organizationId, selection.selected);
  const { agents, needsAgent, nameOf: agentName } = useAgents(organizationId);
  const query = useInfiniteQuery({
    ...leads.queries.list(organizationId, list.params),
    placeholderData: keepPreviousData,
  });
  const rows = useMemo(
    () => (query.data?.pages ?? []).flatMap((page) => page.leads),
    [query.data],
  );

  // The sheet is on this page already: no wait for the server in between.
  const open = (leadId: string) =>
    window.history.pushState(null, "", selection.hrefFor(leadId));

  /** Old rows stay, dimmed, until the ones for the new rules arrive. */
  const isStale = query.isPlaceholderData || list.isSettling;
  // The server cannot know the width of the screen, so not which toolbar to
  // draw: until then its place is held, as it is for the first leads.
  const isScreenKnown = useMediaQuery("(min-width: 0px)");
  const isStarting = !isScreenKnown || (query.isPending && list.isUnfiltered);
  const isWorkspaceEmpty =
    query.isSuccess && !isStale && list.isUnfiltered && rows.length === 0;
  // The server sends no total, so with more pages the number is a lower bound.
  const count = { count: rows.length };
  const result = query.hasNextPage
    ? t("leads.countOver", count)
    : t("leads.count", count);
  const doneLabel = query.hasNextPage
    ? t("leads.showCountOver", count)
    : t("leads.showCount", count);

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        className={LEADS_HEADER_CLASS}
        title={
          rows.length > 0 ? (
            <>
              {t("leads.title")}
              <Count aria-hidden tone="plain" className="ms-2 text-base">
                <bdi dir="ltr">
                  {rows.length}
                  {query.hasNextPage ? "+" : null}
                </bdi>
              </Count>
            </>
          ) : (
            t("leads.title")
          )
        }
      />
      {isWorkspaceEmpty ? (
        <EmptyState
          icon={<Icons.UserRoundPlus />}
          title={t("leads.emptyTitle")}
          description={t("leads.emptyDescription")}
        >
          {needsAgent ? (
            <SetUpAgentLink organizationSlug={organizationSlug} />
          ) : null}
        </EmptyState>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          {isStarting ? (
            <ToolbarSkeleton />
          ) : (
            <LeadsToolbar
              list={list}
              agents={agents}
              // No number while a new one is on its way.
              doneLabel={query.data && !isStale ? doneLabel : undefined}
            />
          )}
          {/* The number beside the title, said when a search or filter ends. */}
          <p role="status" className="sr-only">
            {query.data && !isStale ? result : null}
          </p>
          {query.isPending ? (
            <div role="status">
              <span className="sr-only">{t("leads.loading")}</span>
              <LeadsListSkeleton />
            </div>
          ) : !query.data ? (
            <ErrorRetry
              title={t("leads.listError")}
              description={
                errorKeyOf(query.error) === "errorForbidden"
                  ? t("records.errorForbidden")
                  : t("loadError.fix")
              }
              retryLabel={t("records.retry")}
              onRetry={() => query.refetch()}
            />
          ) : (
            <div
              aria-busy={isStale}
              className={cn(
                "flex flex-col gap-4 transition-opacity motion-reduce:transition-none",
                isStale && "opacity-60",
              )}
            >
              {rows.length > 0 ? (
                <LeadsList
                  rows={rows}
                  hrefFor={selection.hrefFor}
                  onOpen={open}
                  openId={selection.selected}
                />
              ) : (
                <EmptyState
                  icon={<Icons.Search />}
                  title={t("leads.emptyFilteredTitle")}
                  description={t(
                    list.isSearchOnly
                      ? "leads.emptySearchDescription"
                      : "leads.emptyFilteredDescription",
                  )}
                >
                  <Button variant="outline" onClick={list.clear}>
                    {t(
                      list.isSearchOnly
                        ? "leads.clearSearch"
                        : "records.clearFilters",
                    )}
                  </Button>
                </EmptyState>
              )}
              <LoadMore query={query} shown={rows.length} />
            </div>
          )}
        </div>
      )}
      <LeadSheet
        organizationId={organizationId}
        organizationSlug={organizationSlug}
        leadId={selection.selected}
        summary={rows.find(({ id }) => id === selection.selected)}
        agentName={agentName}
        onOpen={open}
        onClose={() =>
          window.history.replaceState(null, "", selection.hrefFor(undefined))
        }
      />
    </div>
  );
}
