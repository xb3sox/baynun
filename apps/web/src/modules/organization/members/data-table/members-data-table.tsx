"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { pickBy } from "@workspace/shared/utils";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DataTable } from "@workspace/ui-web/data-table/data-table";
import { DataTableToolbar } from "@workspace/ui-web/data-table/data-table-toolbar";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { authClient } from "~/lib/auth/client";
import { useDataTable } from "~/modules/common/hooks/use-data-table";
import { formatDate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LtrValue } from "~/modules/common/records/values";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { neverLoaded } from "~/modules/inbox/lib/api";
import { organization } from "~/modules/organization/lib/api";
import {
  isCompactTable,
  isOnePage,
} from "~/modules/organization/lib/compact-table";
import { memberActions } from "~/modules/organization/lib/member-actions";
import { MEMBERS_START } from "~/modules/organization/lib/team-lists";
import { useLastPage } from "~/modules/organization/lib/use-last-page";

import { LoadingStatus } from "../loading-status";
import { MemberDialogs } from "../member-dialogs";
import { MemberAvatar, MemberName } from "../member-name";
import { MEMBERS_TABLE, PeopleSkeleton, UNDER_TABS } from "../people-table";
import { useColumns } from "./columns";

import type { MemberAccess } from "../../lib/use-member-access";
import type { MemberDialog } from "../member-dialogs";
import type { Member } from "@workspace/auth";

interface MembersDataTableProps {
  readonly organizationId: string;
  readonly access: MemberAccess;
  /** Everyone, as far as known: the number beside its tab. */
  readonly total: number | undefined;
}

/** Everyone in the workspace, and what this person may do to each of them. */
export const MembersDataTable = ({
  organizationId,
  access,
  total,
}: MembersDataTableProps) => {
  const { t, i18n } = useTranslation(["common", "organization", "dashboard"]);
  const { data: session } = authClient.useSession();
  const userId = session?.user.id;
  const [dialog, setDialog] = useState<MemberDialog | null>(null);
  /** The one the open window is about, kept while it closes. */
  const [asked, setAsked] = useState<Member | null>(null);

  const canUpdate = access.can({ member: ["update"] });
  const canDelete = access.can({ member: ["delete"] });
  // An owner may step down or leave only while another owner stays.
  const { data: canLeave } = useQuery({
    ...organization.queries.canLeave({ id: organizationId, userId }),
    enabled: access.role === MemberRole.OWNER && !!userId,
  });

  const ask = (next: MemberDialog, member: Member) => {
    setAsked(member);
    setDialog(next);
  };

  const renderMenu = (member: Member) => {
    const isMe = member.userId === userId;
    const { canChangeRole, canRemove } = memberActions({
      viewerRole: access.role,
      canUpdate,
      canDelete,
      member,
      isMe,
      hasOtherOwner: !!canLeave?.allowed,
    });
    if (!canChangeRole && !canRemove) return null;
    return (
      <RowMenu name={member.user.name}>
        {canChangeRole ? (
          <DropdownMenuItem onClick={() => ask("role", member)}>
            <Icons.Pencil aria-hidden />
            {t("organization:members.update.role.cta")}
          </DropdownMenuItem>
        ) : null}
        {canRemove ? (
          <DropdownMenuItem
            variant="destructive"
            onClick={() => ask(isMe ? "leave" : "remove", member)}
          >
            {isMe ? (
              <Icons.LogOut aria-hidden className="rtl:-scale-x-100" />
            ) : (
              <Icons.Trash aria-hidden />
            )}
            {isMe
              ? t("organization:leave.cta")
              : t("organization:members.remove.cta")}
          </DropdownMenuItem>
        ) : null}
      </RowMenu>
    );
  };
  const hasMenus = canUpdate || canDelete;

  const { table, query } = useDataTable({
    persistance: "local",
    columns: useColumns({
      userId,
      renderMenu: hasMenus ? renderMenu : undefined,
    }),
    initialState: {
      ...MEMBERS_START,
      columnVisibility: { q: false },
    },
    enableRowSelection: false,
    query: ({ page, perPage, sorting, filters }) =>
      organization.queries.members.getAll({
        id: organizationId,
        page: page.toString(),
        perPage: perPage.toString(),
        sort: JSON.stringify(sorting),
        ...pickBy(filters, Boolean),
      }),
  });

  useLastPage(table, query.data?.total);

  const isFailed = neverLoaded(query);
  const isFiltered = table.state.columnFilters.length > 0;
  // A small team reads as a plain list: no filters, no pager (#292). How many
  // there are counts, not how many a search found: the rows follow the search
  // half a second later, and it must not come and go with them.
  const isCompact = isCompactTable({ total: total ?? 0, isFiltered });

  return (
    <div
      className={cn(
        "flex w-full min-w-0 flex-col gap-3",
        isCompact && !isFailed && UNDER_TABS,
      )}
    >
      {isCompact || (isFailed && !isFiltered) ? null : (
        <DataTableToolbar table={table} />
      )}
      {isFailed ? (
        <LoadErrorRow
          title={t("organization:members.loadError")}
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
          className={MEMBERS_TABLE}
          renderRowCard={({ original: member }) => (
            <div className="flex items-start gap-3 px-4 py-3">
              <MemberAvatar name={member.user.name} image={member.user.image} />
              <div className="text-muted-foreground min-w-0 flex-1 text-[0.8125rem] wrap-anywhere">
                <span className="text-foreground text-sm">
                  <MemberName
                    name={member.user.name}
                    isMe={member.userId === userId}
                  />
                </span>
                <p>
                  <LtrValue>{member.user.email}</LtrValue>
                </p>
                <p>
                  {t("organization:members.summary", {
                    role: t(member.role),
                    date: formatDate(member.createdAt, i18n.language),
                  })}
                </p>
              </div>
              <div className="-me-2 -mt-1">{renderMenu(member)}</div>
            </div>
          )}
          // Never empty: whoever reads it is in it. So the rows are on their way.
          emptyState={
            <LoadingStatus>
              <PeopleSkeleton avatar total={total} />
            </LoadingStatus>
          }
          filteredEmptyState={
            <EmptyState
              icon={<Icons.Search />}
              title={t("organization:members.noMatch")}
            >
              <Button
                variant="outline"
                onClick={() => table.resetColumnFilters(true)}
              >
                {t("dashboard:records.clearFilters")}
              </Button>
            </EmptyState>
          }
        />
      )}
      {asked ? (
        <MemberDialogs
          key={asked.id}
          member={asked}
          isMe={asked.userId === userId}
          access={access}
          open={dialog}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
};
