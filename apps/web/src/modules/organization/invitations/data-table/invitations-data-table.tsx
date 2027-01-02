"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { pickBy } from "@workspace/shared/utils";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DataTable } from "@workspace/ui-web/data-table/data-table";
import { DataTableToolbar } from "@workspace/ui-web/data-table/data-table-toolbar";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { useDataTable } from "~/modules/common/hooks/use-data-table";
import { LtrValue } from "~/modules/common/records/values";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { neverLoaded } from "~/modules/inbox/lib/api";
import { organization } from "~/modules/organization/lib/api";
import {
  isCompactTable,
  isOnePage,
} from "~/modules/organization/lib/compact-table";

import { invitationState } from "../../lib/invitation-state";
import { INVITATIONS_START } from "../../lib/team-lists";
import { useLastPage } from "../../lib/use-last-page";
import { LoadingStatus } from "../../members/loading-status";
import {
  PEOPLE_TABLE,
  PeopleSkeleton,
  UNDER_TABS,
} from "../../members/people-table";
import {
  Actions,
  expiryOf,
  InvitationStatusBadge,
  useColumns,
} from "./columns";

import type { MemberAccess } from "../../lib/use-member-access";
import type { ColumnFiltersState } from "@tanstack/react-table";
import type { Invitation } from "@workspace/auth";

interface InvitationsDataTableProps {
  readonly organizationId: string;
  readonly access: MemberAccess;
  /** The open ones, as far as known: the number beside its tab. */
  readonly total: number | undefined;
}

const isPendingOnly = (filters: ColumnFiltersState) =>
  JSON.stringify(filters) === JSON.stringify(INVITATIONS_START.columnFilters);

const Loading = ({ total }: Pick<InvitationsDataTableProps, "total">) => (
  <LoadingStatus>
    <PeopleSkeleton total={total} />
  </LoadingStatus>
);

/** Who was asked to join. Render it only for who may invite. */
export const InvitationsDataTable = ({
  organizationId,
  access,
  total,
}: InvitationsDataTableProps) => {
  const { t, i18n } = useTranslation(["common", "organization", "dashboard"]);
  const { table, query } = useDataTable({
    persistance: "local",
    columns: useColumns(access),
    initialState: INVITATIONS_START,
    enableRowSelection: false,
    query: ({ page, perPage, sorting, filters }) =>
      organization.queries.invitations.getAll({
        id: organizationId,
        page: page.toString(),
        perPage: perPage.toString(),
        sort: JSON.stringify(sorting),
        ...pickBy(filters, Boolean),
      }),
  });
  useLastPage(table, query.data?.total);
  // Only its total: are there answered ones behind the pending ones?
  const { data: all } = useQuery(
    organization.queries.invitations.getAll({
      id: organizationId,
      page: "1",
      perPage: "1",
    }),
  );
  /** Asked for the others too: the search and the filters stay from then on. */
  const [isFull, setIsFull] = useState(false);

  /** Their role, and the date while it still says something. */
  const summaryOf = (invitation: Invitation) => {
    const role = t(invitation.role);
    const state = invitationState(invitation);
    if (state !== "pending" && state !== "expired") return role;
    return t(
      state === "pending"
        ? "organization:invitations.expiresOn"
        : "organization:invitations.expiredOn",
      { role, date: expiryOf(invitation, i18n.language) },
    );
  };

  const filters = table.state.columnFilters;
  const isStart = isPendingOnly(filters);
  // A few open invitations read as a plain list. The search and the filters
  // come with a longer list, or once the person asks for the others too.
  const isCompact = isCompactTable({
    total: total ?? 0,
    isFiltered: isFull || !isStart,
  });
  const isFailed = neverLoaded(query);

  const hasOthers =
    isCompact && !!all && !!query.data && all.total > query.data.total;
  const showAll = hasOthers ? (
    <Button
      variant="outline"
      onClick={() => {
        setIsFull(true);
        table.resetColumnFilters(true);
      }}
    >
      {t("organization:invitations.showAll")}
    </Button>
  ) : null;

  const nobody = (
    <EmptyState
      icon={<Icons.MailPlus />}
      title={t("organization:invitations.empty")}
    >
      {showAll}
    </EmptyState>
  );

  return (
    <div
      className={cn(
        "flex w-full min-w-0 flex-col gap-3",
        isCompact && !isFailed && total !== 0 && UNDER_TABS,
      )}
    >
      {isCompact || (isFailed && isStart) ? null : (
        <DataTableToolbar table={table} />
      )}
      {isFailed ? (
        <LoadErrorRow
          title={t("organization:invitations.loadError")}
          retryLabel={t("dashboard:records.retry")}
          onRetry={() => query.refetch()}
        />
      ) : (
        <DataTable
          table={table}
          hidePagination={isOnePage({
            total: query.data?.total,
            pageIndex: table.state.pagination.pageIndex,
          })}
          // Between a phone and 1024 px the role stands under the address.
          className={cn(
            PEOPLE_TABLE,
            "max-lg:[&_td:nth-child(2)]:hidden max-lg:[&_th:nth-child(2)]:hidden",
          )}
          renderRowCard={({ original: invitation }) => (
            // The menu ends the first line, "Resend" the second.
            <div className="grid grid-cols-[minmax(0,1fr)_auto_2.75rem] items-center gap-x-1 ps-4 pe-2 pt-1 pb-2">
              <p className="col-span-2 flex min-h-11 items-center text-sm font-medium wrap-anywhere">
                <span>
                  <LtrValue>{invitation.email}</LtrValue>
                </span>
              </p>
              <Actions invitation={invitation} access={access} />
              <div className="text-muted-foreground col-start-1 row-start-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8125rem] wrap-anywhere">
                <InvitationStatusBadge invitation={invitation} />
                <span>{summaryOf(invitation)}</span>
              </div>
            </div>
          )}
          filteredEmptyState={
            isStart ? (
              total === 0 ? (
                nobody
              ) : (
                <Loading total={total} />
              )
            ) : (
              <EmptyState
                icon={<Icons.Search />}
                title={t("organization:invitations.noMatch")}
              >
                <Button
                  variant="outline"
                  onClick={() => table.resetColumnFilters(true)}
                >
                  {t("dashboard:records.clearFilters")}
                </Button>
              </EmptyState>
            )
          }
          // The filters go at once, the rows come half a second later.
          emptyState={all?.total ? <Loading total={all.total} /> : nobody}
        />
      )}
      {showAll && query.data?.total ? (
        <div className="flex justify-center">{showAll}</div>
      ) : null}
    </div>
  );
};
