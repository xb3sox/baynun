"use client";

import {
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { useMediaQuery } from "@workspace/ui-web";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { errorKeyOf } from "~/modules/common/records/errors";
import { SetUpAgentLink } from "~/modules/common/records/set-up-agent-link";
import { useSelectedParam } from "~/modules/common/records/use-selected-param";
import { useAgents } from "~/modules/common/records/use-workspace-lookups";
import { LoadMore } from "~/modules/leads/components/load-more";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { appointments } from "../lib/api";
import { groupAppointments, summaryOf } from "../lib/state";
import { useAppointmentDialog } from "../lib/use-appointment-dialog";
import { useAppointmentList } from "../lib/use-appointment-list";
import { useKeptFocus } from "../lib/use-kept-focus";
import { ActionDialog } from "./action-dialog";
import { AppointmentGroups, closedButton } from "./appointment-groups";
import { AppointmentSheet } from "./appointment-sheet";
import {
  AppointmentsListSkeleton,
  AppointmentsSkeleton,
  FilterSkeleton,
  HEADER_LINE,
  useAppointmentsHeader,
} from "./appointments-skeleton";
import { AppointmentsToolbar } from "./appointments-toolbar";

const CLOCK_TICK_MS = 60_000;

export function AppointmentsView() {
  const { activeOrganization } = useActiveOrganization();
  if (!activeOrganization) return <AppointmentsSkeleton />;
  return (
    <Appointments
      key={activeOrganization.id}
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
    />
  );
}

/** Time passes while the page is open, not only when the data changes. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const rowLink = (id: string) =>
  document.querySelector<HTMLElement>(
    `[data-appointment-id="${CSS.escape(id)}"] a`,
  ) ?? closedButton();

function Appointments({
  organizationId,
  organizationSlug,
}: {
  organizationId: string;
  organizationSlug: string;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const selection = useSelectedParam("appointment");
  const list = useAppointmentList();
  const { agents, needsAgent, nameOf: agentName } = useAgents(organizationId);
  const query = useInfiniteQuery({
    ...appointments.queries.list(organizationId, list.params),
    placeholderData: keepPreviousData,
  });
  const rows = useMemo(
    () => (query.data?.pages ?? []).flatMap((page) => page.appointments),
    [query.data],
  );
  const now = useNow();
  const groups = useMemo(() => groupAppointments(rows, now), [rows, now]);
  const keptFocus = useKeptFocus(groups, closedButton);

  const actions = useAppointmentDialog(organizationId, (id) => {
    const row = rows.find((appointment) => appointment.id === id);
    // Opened by a link: only the sheet has it.
    const loaded = queryClient.getQueryData(
      appointments.queries.detail(organizationId, id).queryKey,
    );
    return row ?? (loaded && summaryOf(loaded));
  });

  // The sheet is on this page already: no wait for the server in between.
  const open = (id: string) =>
    window.history.pushState(null, "", selection.hrefFor(id));

  const header = useAppointmentsHeader();
  /** Old rows stay, dimmed, until the ones for the new rules arrive. */
  const isStale = query.isPlaceholderData;
  // The server cannot know the width of the screen, so not which filter to
  // draw: until then its place is held.
  const isScreenKnown = useMediaQuery("(min-width: 0px)");
  const isWorkspaceEmpty =
    query.isSuccess && !isStale && list.isUnfiltered && rows.length === 0;
  // The server sends no total, so with more pages the number is a lower bound.
  const count = { count: rows.length };
  const result = query.hasNextPage
    ? t("appointments.countOver", count)
    : t("appointments.count", count);
  const doneLabel = query.hasNextPage
    ? t("appointments.showCountOver", count)
    : t("appointments.showCount", count);

  return (
    <div className="flex w-full min-w-0 flex-col gap-6" {...keptFocus}>
      <div className={HEADER_LINE}>
        <PageHeader {...header} />
        {isWorkspaceEmpty ? null : isScreenKnown ? (
          <AppointmentsToolbar
            list={list}
            agents={agents}
            // No number while a new one is on its way.
            doneLabel={query.data && !isStale ? doneLabel : undefined}
          />
        ) : (
          <FilterSkeleton />
        )}
      </div>
      {/* How many there are, said when a filter ends. */}
      <p role="status" className="sr-only">
        {query.data && !isStale ? result : null}
      </p>
      {isWorkspaceEmpty ? (
        <EmptyState
          icon={<Icons.Calendar />}
          title={t("appointments.emptyTitle")}
          description={t("appointments.emptyDescription")}
        >
          {needsAgent ? (
            <SetUpAgentLink organizationSlug={organizationSlug} />
          ) : null}
        </EmptyState>
      ) : query.isPending ? (
        <AppointmentsListSkeleton />
      ) : !query.data ? (
        <ErrorRetry
          title={t("appointments.listError")}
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
            <AppointmentGroups
              groups={groups}
              hasMore={query.hasNextPage}
              organizationSlug={organizationSlug}
              openId={selection.selected}
              hrefFor={selection.hrefFor}
              onOpen={open}
              agentName={agentName}
              hasAgents={agents.length > 1}
              now={now}
              pendingId={actions.pendingId}
              onAction={actions.start}
            />
          ) : (
            <EmptyState
              icon={<Icons.Filter />}
              title={t("appointments.emptyFilteredTitle")}
              description={t("appointments.emptyFilteredDescription")}
            >
              <Button variant="outline" onClick={list.clear}>
                {t("records.clearFilters")}
              </Button>
            </EmptyState>
          )}
          {query.hasNextPage ? (
            <p className="text-muted-foreground text-center text-[0.8125rem]">
              {t("appointments.partialHint")}
            </p>
          ) : null}
          <LoadMore
            query={query}
            shown={rows.length}
            errorTitle={t("appointments.listError")}
            findRow={(index) => {
              const row = rows[index];
              return row && rowLink(row.id);
            }}
          />
        </div>
      )}
      <AppointmentSheet
        organizationId={organizationId}
        organizationSlug={organizationSlug}
        appointmentId={selection.selected}
        summary={rows.find(({ id }) => id === selection.selected)}
        agentName={agentName}
        now={now}
        isBusy={actions.pendingId !== undefined}
        isPending={
          actions.pendingId !== undefined &&
          actions.pendingId === selection.selected
        }
        onAction={actions.start}
        onClose={() =>
          window.history.replaceState(null, "", selection.hrefFor(undefined))
        }
        fallbackFocus={closedButton}
      />
      <ActionDialog organizationId={organizationId} {...actions.dialogProps} />
    </div>
  );
}
