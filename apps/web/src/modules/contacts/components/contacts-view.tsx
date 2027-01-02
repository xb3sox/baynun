"use client";

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { useBreakpoint } from "@workspace/ui-web";
import { Button } from "@workspace/ui-web/button";
import { Count } from "@workspace/ui-web/count";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import {
  canUseNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { errorKeyOf } from "~/modules/common/records/errors";
import { RowMenu } from "~/modules/common/records/row-menu";
import { saveBlob } from "~/modules/common/save-blob";
import { inbox } from "~/modules/inbox/lib/api";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { contacts } from "../lib/api";
import { isEmptyFilter } from "../lib/state";
import { useContactList } from "../lib/use-contact-list";
import { ContactsList, ContactsListSkeleton } from "./contacts-list";
import {
  ContactsSkeleton,
  HeaderActionsSkeleton,
  ToolbarSkeleton,
  useContactsHeader,
} from "./contacts-skeleton";
import { ContactsToolbar } from "./contacts-toolbar";
import { FieldsSheet } from "./fields-sheet";
import { ImportDialog } from "./import-dialog";

import type { ContactListParams } from "../lib/api";

// The contact page still draws with these two.
export { ContactLines, TypedPhone } from "./contact-lines";

const EXPORT_LIMIT = 20_000;

export function ContactsView() {
  const { activeOrganization, activeMember, isMemberLoading } =
    useActiveOrganization();
  if (!activeOrganization) return <ContactsSkeleton />;
  return (
    <Contacts
      key={activeOrganization.id}
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
      isAdmin={
        isMemberLoading
          ? undefined
          : canUseNav("admin", toNavRole(activeMember?.role))
      }
    />
  );
}

function Contacts({
  organizationId,
  organizationSlug,
  isAdmin,
}: {
  organizationId: string;
  organizationSlug: string;
  /** Undefined until the role is known. */
  isAdmin: boolean | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const header = useContactsHeader();
  const [dialog, setDialog] = useState<"fields" | "import" | undefined>();
  const [isSavingSegment, setIsSavingSegment] = useState(false);
  /** A new number for every import, so none starts with the last one's file. */
  const [importRun, setImportRun] = useState(0);
  const startImport = () => {
    setImportRun((run) => run + 1);
    setDialog("import");
  };
  const fields = useQuery(contacts.queries.fields(organizationId));
  const segments = useQuery(contacts.queries.segments(organizationId));
  const labels = useQuery(inbox.queries.labels(organizationId));
  const list = useContactList(organizationId, segments.data);
  const query = useInfiniteQuery({
    ...contacts.queries.list(organizationId, list.params),
    placeholderData: keepPreviousData,
  });
  const rows = useMemo(
    () => (query.data?.pages ?? []).flatMap((page) => page.contacts),
    [query.data],
  );

  // An address can name a segment that was deleted since.
  const isSegmentGone =
    segments.isSuccess && Boolean(list.segmentId) && !list.segment;
  const { open } = list;
  useEffect(() => {
    if (isSegmentGone) open(undefined);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `open` is new on every render
  }, [isSegmentGone]);

  const isUnfiltered = !list.segmentId && isEmptyFilter(list.filter);
  /** On a phone the header's "..." has this; wider, a button by the rules. */
  const saveSegment =
    !list.segmentId && !isEmptyFilter(list.filter)
      ? () => setIsSavingSegment(true)
      : undefined;
  /** Old rows stay, dimmed, until the ones for the new rules arrive. */
  const isStale = query.isPlaceholderData || list.isSettling;
  const hasNone =
    query.isSuccess && !isStale && isUnfiltered && rows.length === 0;
  const isWorkspaceEmpty = hasNone && isAdmin !== undefined;
  const isStarting =
    segments.isPending ||
    (query.isPending && isUnfiltered) ||
    (hasNone && !isWorkspaceEmpty);
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  // The server sends no total, so with more pages the number is a lower bound.
  const result = query.data
    ? query.hasNextPage
      ? t("contacts.countOver", { count: rows.length })
      : t("contacts.count", { count: rows.length })
    : undefined;
  // No number while a new one is on its way: the old one is for other rules.
  const doneLabel =
    query.data && !isStale
      ? query.hasNextPage
        ? t("contacts.showCountOver", { count: rows.length })
        : t("contacts.showCount", { count: rows.length })
      : undefined;

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        {...header}
        title={
          rows.length > 0 ? (
            <>
              {header.title}
              <Count aria-hidden tone="plain" className="ms-2 text-base">
                <bdi dir="ltr">
                  {rows.length}
                  {query.hasNextPage ? "+" : null}
                </bdi>
              </Count>
            </>
          ) : (
            header.title
          )
        }
        actions={
          isAdmin === undefined ? (
            <HeaderActionsSkeleton />
          ) : isAdmin ? (
            <>
              <HeaderMenu
                organizationId={organizationId}
                params={list.params}
                canExport={rows.length > 0}
                onFields={() => setDialog("fields")}
                onSaveSegment={saveSegment}
              />
              {/* An empty workspace has this button in the middle instead. */}
              {isWorkspaceEmpty ? null : (
                <Button onClick={startImport}>
                  {t("contacts.actions.import")}
                </Button>
              )}
            </>
          ) : saveSegment ? (
            <div className="md:hidden">
              <RowMenu name={t("contacts.title")}>
                <SaveSegmentItem onClick={saveSegment} />
              </RowMenu>
            </div>
          ) : null
        }
      />
      {isWorkspaceEmpty ? (
        <EmptyState
          icon={<Icons.UsersRound />}
          title={t("contacts.emptyTitle")}
          description={
            isAdmin
              ? t("contacts.emptyDescription")
              : t("contacts.emptyDescriptionMember")
          }
        >
          {isAdmin ? (
            <Button onClick={startImport}>
              {t("contacts.actions.import")}
            </Button>
          ) : null}
        </EmptyState>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          {isStarting ? (
            <ToolbarSkeleton />
          ) : (
            <ContactsToolbar
              organizationId={organizationId}
              isAdmin={isAdmin === true}
              list={list}
              segments={segments.data}
              onReloadSegments={() => void segments.refetch()}
              fields={fields.data ?? []}
              labels={labels.data?.labels}
              doneLabel={doneLabel}
              isSaving={isSavingSegment}
              onSavingChange={setIsSavingSegment}
            />
          )}
          {/* The number beside the title, said when a search or filter ends. */}
          <p role="status" className="sr-only">
            {isStale ? null : result}
          </p>
          {isStarting || query.isPending ? (
            <div role="status">
              <span className="sr-only">{t("contacts.loading")}</span>
              <ContactsListSkeleton />
            </div>
          ) : !query.data ? (
            <ErrorRetry
              title={t("contacts.listError")}
              description={
                errorKeyOf(query.error) === "errorForbidden"
                  ? t("records.errorForbidden")
                  : t("loadError.fix")
              }
              retryLabel={t("records.retry")}
              onRetry={() => void query.refetch()}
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
                <ContactsList
                  organizationId={organizationId}
                  rows={rows}
                  hrefFor={paths.contacts.contact}
                />
              ) : (
                <EmptyState
                  icon={<Icons.Search />}
                  title={t("contacts.emptyFilteredTitle")}
                  description={t("contacts.emptyFilteredDescription")}
                >
                  <Button variant="outline" onClick={() => open(undefined)}>
                    {t("records.clearFilters")}
                  </Button>
                </EmptyState>
              )}
              {query.isFetchNextPageError ? (
                <p role="alert" className="text-center text-sm">
                  {t("contacts.listError")}
                </p>
              ) : null}
              {query.hasNextPage ? (
                <Button
                  variant="outline"
                  className="self-center"
                  disabled={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                >
                  {query.isFetchingNextPage
                    ? t("records.loadingMore")
                    : query.isFetchNextPageError
                      ? t("records.retry")
                      : t("records.loadMore")}
                </Button>
              ) : null}
            </div>
          )}
        </div>
      )}
      {isAdmin ? (
        <>
          <FieldsSheet
            organizationId={organizationId}
            open={dialog === "fields"}
            onOpenChange={(next) => setDialog(next ? "fields" : undefined)}
          />
          <ImportDialog
            key={importRun}
            organizationId={organizationId}
            open={dialog === "import"}
            onOpenChange={(next) => setDialog(next ? "import" : undefined)}
          />
        </>
      ) : null}
    </div>
  );
}

/** What admins need now and then: export what the list shows, and fields. */
function HeaderMenu({
  organizationId,
  params,
  canExport,
  onFields,
  onSaveSegment,
}: {
  organizationId: string;
  params: ContactListParams;
  canExport: boolean;
  onFields: () => void;
  /** Undefined while there are no rules to save. */
  onSaveSegment: (() => void) | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const isPhone = useBreakpoint("md", "max");
  const exportContacts = useMutation({
    ...contacts.mutations.export,
    onMutate: () =>
      toast.add({
        title: t("contacts.actions.exporting"),
        type: "loading",
        timeout: 0,
      }),
    onSuccess: ({ blob, filename, truncated }) => {
      saveBlob(blob, filename);
      toast.add({
        title: truncated
          ? t("contacts.actions.exportTruncated", { count: EXPORT_LIMIT })
          : t("contacts.actions.exported"),
        type: truncated ? "warning" : "success",
      });
    },
    onError: (error) =>
      toast.add({ title: t(`records.${errorKeyOf(error)}`), type: "error" }),
    onSettled: (_data, _error, _variables, toastId) => {
      if (toastId) toast.close(toastId);
    },
  });
  return (
    <RowMenu name={t("contacts.title")}>
      {isPhone && onSaveSegment ? (
        <SaveSegmentItem onClick={onSaveSegment} />
      ) : null}
      {canExport ? (
        <DropdownMenuItem
          disabled={exportContacts.isPending}
          onClick={() => exportContacts.mutate({ organizationId, params })}
        >
          <Icons.Download aria-hidden />
          {t("contacts.actions.export")}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onClick={onFields}>
        <Icons.Settings2 aria-hidden />
        {t("contacts.actions.fields")}
      </DropdownMenuItem>
    </RowMenu>
  );
}

function SaveSegmentItem({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation("dashboard");
  return (
    <DropdownMenuItem onClick={onClick}>
      <Icons.Plus aria-hidden />
      {t("contacts.segments.save")}
    </DropdownMenuItem>
  );
}
