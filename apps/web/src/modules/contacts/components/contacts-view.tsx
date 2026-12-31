"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Card } from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Skeleton } from "@workspace/ui-web/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { AgentEmptyState } from "~/modules/agents/components/agent-empty-state";
import {
  canUseNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { errorKeyOf } from "~/modules/common/records/errors";
import { formatDateTime } from "~/modules/common/records/format";
import { SearchField } from "~/modules/common/records/search-field";
import { useDebouncedValue } from "~/modules/common/records/use-debounced-value";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { ChannelIcon } from "~/modules/inbox/components/conversation-meta";
import { inbox } from "~/modules/inbox/lib/api";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { contacts } from "../lib/api";
import {
  CONTACT_CHANNELS,
  contactLabel,
  EMPTY_DRAFT,
  FIELD_OPS,
  isEmptyFilter,
  toContactFilter,
} from "../lib/state";
import { useContactError } from "../lib/use-contact-error";
import { FieldsDialog } from "./fields-dialog";
import { FilterSelect } from "./filter-select";
import { ImportDialog } from "./import-dialog";
import { SegmentDialog } from "./segment-dialog";
import { WhatsAppBadge } from "./whatsapp-badge";

import type { ContactListParams } from "../lib/api";
import type { FieldOp, FilterDraft } from "../lib/state";
import type { ContactSummary } from "../lib/types";

const SEARCH_DEBOUNCE_MS = 300;
const BUILT_IN_FIELDS = ["name", "email", "phone"] as const;

export function ContactsView() {
  const { activeOrganization, activeMember } = useActiveOrganization();
  if (!activeOrganization) return <ViewSkeleton />;
  return (
    <Contacts
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
      isAdmin={canUseNav("admin", toNavRole(activeMember?.role))}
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
  isAdmin: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const filterId = useId();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<FilterDraft>(EMPTY_DRAFT);
  const [segmentId, setSegmentId] = useState<string | undefined>();
  const [dialog, setDialog] = useState<
    "fields" | "import" | "segment" | undefined
  >();
  const search = useDebouncedValue(draft.search, SEARCH_DEBOUNCE_MS);

  const fields = useQuery(contacts.queries.fields(organizationId));
  const segments = useQuery(contacts.queries.segments(organizationId));
  const labels = useQuery(inbox.queries.labels(organizationId));

  const filter = useMemo(
    () => toContactFilter({ ...draft, search }),
    [draft, search],
  );
  const params: ContactListParams = useMemo(
    () => ({ segmentId, filter }),
    [segmentId, filter],
  );
  // Search and segment stay visible. Count only applied rules in the disclosure.
  const ruleCount = Object.keys(filter).filter((key) => key !== "q").length;
  const hasFilters =
    Boolean(segmentId) || !isEmptyFilter(toContactFilter(draft));

  const query = useInfiniteQuery(contacts.queries.list(organizationId, params));
  const rows = useMemo(
    () => (query.data?.pages ?? []).flatMap((page) => page.contacts),
    [query.data],
  );
  const isLoading = query.isPending || draft.search.trim() !== search.trim();

  const exportContacts = useMutation({
    ...contacts.mutations.export,
    onSuccess: ({ blob, filename, truncated }) => {
      saveBlob(blob, filename);
      toast.add({
        title: truncated
          ? t("contacts.actions.exportTruncated", { count: 20_000 })
          : t("contacts.actions.exported"),
        type: truncated ? "warning" : "success",
      });
    },
    onError: (error) =>
      toast.add({ title: t(`records.${errorKeyOf(error)}`), type: "error" }),
  });
  const deleteSegment = useMutation({
    ...contacts.mutations.deleteSegment,
    onSuccess: async () => {
      setSegmentId(undefined);
      toast.add({ title: t("contacts.segments.deleted"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: contacts.queries.segments(organizationId).queryKey,
      });
    },
    onError: (error) =>
      toast.add({ title: contactError(error), type: "error" }),
  });

  const set = (patch: Partial<FilterDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const clearFilters = () => {
    setDraft(EMPTY_DRAFT);
    setSegmentId(undefined);
  };
  const selectedSegment = segments.data?.find((s) => s.id === segmentId);
  const fieldItems = [
    ...BUILT_IN_FIELDS.map((key) => ({
      value: key,
      label: t(`contacts.filters.builtIn.${key}`),
    })),
    ...(fields.data ?? []).map((field) => ({
      value: field.key,
      label: field.label,
    })),
  ];
  const paths = pathsConfig.dashboard.organization(organizationSlug);

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title={t("contacts.title")}
        description={t("contacts.description")}
        actions={
          isAdmin ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setDialog("fields")}>
                <Icons.Settings2 aria-hidden />
                {t("contacts.actions.fields")}
              </Button>
              <Button variant="outline" onClick={() => setDialog("import")}>
                <Icons.Upload aria-hidden />
                {t("contacts.actions.import")}
              </Button>
              <Button
                variant="outline"
                disabled={exportContacts.isPending}
                onClick={() =>
                  exportContacts.mutate({ organizationId, params })
                }
              >
                <Icons.Download aria-hidden />
                {t("contacts.actions.export")}
              </Button>
            </div>
          ) : null
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span
          aria-current="page"
          className="bg-muted rounded-lg p-3 font-medium"
        >
          {t("contacts.title")}
        </span>
        <Link
          href={paths.leads}
          className="text-primary inline-flex min-h-11 items-center px-3 underline underline-offset-4"
        >
          {t("leads.title")}
        </Link>
      </div>{" "}
      <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <SearchField
            maxLength={120}
            className="flex-1 sm:max-w-xs"
            value={draft.search}
            onChange={(value) => set({ search: value })}
            label={t("contacts.searchLabel")}
            placeholder={t("contacts.searchPlaceholder")}
          />
          <FilterSelect
            id="contacts-segment"
            label={t("contacts.segments.label")}
            anyLabel={t("contacts.segments.all")}
            value={segmentId}
            onChange={setSegmentId}
            items={(segments.data ?? []).map((s) => ({
              value: s.id,
              label: s.name,
            }))}
          />
          {selectedSegment ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={deleteSegment.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    t("contacts.segments.deleteConfirm", {
                      name: selectedSegment.name,
                    }),
                  )
                ) {
                  deleteSegment.mutate({
                    organizationId,
                    segmentId: selectedSegment.id,
                  });
                }
              }}
            >
              <Icons.Trash aria-hidden />
              {t("contacts.segments.delete")}
            </Button>
          ) : null}
        </div>
        <Button
          type="button"
          variant="outline"
          aria-expanded={expanded}
          aria-controls={filterId}
          className="min-h-11 sm:hidden"
          onClick={() => setExpanded((open) => !open)}
        >
          {t("contacts.filters.label")}
          {ruleCount > 0 && (
            <span className="bg-primary text-primary-foreground min-w-5 rounded-full px-1 text-xs leading-5 tabular-nums">
              {ruleCount}
            </span>
          )}
          <Icons.ChevronDown
            aria-hidden
            className={cn("ms-auto", expanded && "rotate-180")}
          />
        </Button>
        <div
          id={filterId}
          role="group"
          aria-label={t("contacts.filters.label")}
          className={cn(
            "flex-col gap-3 sm:flex sm:flex-row sm:flex-wrap sm:items-end",
            expanded ? "flex" : "hidden",
          )}
        >
          <FilterSelect
            id="contacts-channel"
            label={t("contacts.filters.channel")}
            anyLabel={t("contacts.filters.anyChannel")}
            value={draft.channel}
            onChange={(value) =>
              set({
                channel: CONTACT_CHANNELS.find((channel) => channel === value),
              })
            }
            items={CONTACT_CHANNELS.map((channel) => ({
              value: channel,
              label: t(`inbox.channels.${channel}`),
            }))}
          />
          <FilterSelect
            id="contacts-label"
            label={t("contacts.filters.labelFilter")}
            anyLabel={t("contacts.filters.anyLabel")}
            value={draft.labelId}
            onChange={(value) => set({ labelId: value })}
            items={(labels.data?.labels ?? []).map((l) => ({
              value: l.id,
              label: l.name,
            }))}
          />
          <FilterSelect
            id="contacts-field"
            label={t("contacts.filters.field")}
            anyLabel={t("contacts.filters.anyField")}
            value={draft.fieldKey}
            onChange={(value) => set({ fieldKey: value })}
            items={fieldItems}
          />
          {draft.fieldKey ? (
            <>
              <FilterSelect
                id="contacts-field-op"
                label={t("contacts.filters.operator")}
                value={draft.fieldOp}
                onChange={(value) =>
                  set({
                    fieldOp:
                      FIELD_OPS.find((op): op is FieldOp => op === value) ??
                      "eq",
                  })
                }
                items={FIELD_OPS.map((op) => ({
                  value: op,
                  label: t(`contacts.filters.ops.${op}`),
                }))}
              />
              {draft.fieldOp === "eq" || draft.fieldOp === "contains" ? (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="contacts-field-value" className="text-xs">
                    {t("contacts.filters.value")}
                  </Label>
                  <Input
                    id="contacts-field-value"
                    value={draft.fieldValue}
                    maxLength={500}
                    onChange={(e) => set({ fieldValue: e.target.value })}
                    className="w-full sm:w-40"
                  />
                </div>
              ) : null}
            </>
          ) : null}
          <FilterSelect
            id="contacts-whatsapp"
            label={t("contacts.filters.whatsapp")}
            anyLabel={t("contacts.filters.anyConsent")}
            value={
              draft.optedOut === undefined
                ? undefined
                : draft.optedOut
                  ? "out"
                  : "in"
            }
            onChange={(value) =>
              set({
                optedOut: value === undefined ? undefined : value === "out",
              })
            }
            items={[
              { value: "out", label: t("contacts.filters.optedOut") },
              { value: "in", label: t("contacts.filters.notOptedOut") },
            ]}
          />
          {!segmentId && !isEmptyFilter(toContactFilter(draft)) ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDialog("segment")}
            >
              <Icons.PlusCircle aria-hidden />
              {t("contacts.segments.save")}
            </Button>
          ) : null}
          {hasFilters ? (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              <Icons.X aria-hidden />
              {t("records.clearFilters")}
            </Button>
          ) : null}
        </div>
      </Card>
      {query.isError ? (
        <AgentEmptyState
          icon={<Icons.TriangleAlert />}
          title={t("contacts.listError")}
          description={t("loadError.fix")}
        >
          <Button variant="outline" onClick={() => void query.refetch()}>
            {t("records.retry")}
          </Button>
        </AgentEmptyState>
      ) : isLoading ? (
        <ListSkeleton label={t("contacts.loading")} />
      ) : rows.length === 0 ? (
        <AgentEmptyState
          icon={hasFilters ? <Icons.Filter /> : <Icons.UsersRound />}
          title={
            hasFilters
              ? t("contacts.emptyFilteredTitle")
              : t("contacts.emptyTitle")
          }
          description={
            hasFilters
              ? t("contacts.emptyFilteredDescription")
              : t("contacts.emptyDescription")
          }
        >
          {hasFilters ? (
            <Button variant="outline" onClick={clearFilters}>
              {t("records.clearFilters")}
            </Button>
          ) : null}
        </AgentEmptyState>
      ) : (
        <>
          <ContactsTable rows={rows} hrefFor={paths.contacts.contact} />
          <ContactsCards rows={rows} hrefFor={paths.contacts.contact} />
          {query.hasNextPage ? (
            <Button
              variant="outline"
              className="self-center"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {query.isFetchingNextPage
                ? t("records.loadingMore")
                : t("records.loadMore")}
            </Button>
          ) : null}
        </>
      )}
      {isAdmin ? (
        <>
          <FieldsDialog
            organizationId={organizationId}
            open={dialog === "fields"}
            onOpenChange={(open) => setDialog(open ? "fields" : undefined)}
          />
          <ImportDialog
            organizationId={organizationId}
            open={dialog === "import"}
            onOpenChange={(open) => setDialog(open ? "import" : undefined)}
          />
        </>
      ) : null}
      <SegmentDialog
        organizationId={organizationId}
        filter={toContactFilter(draft)}
        open={dialog === "segment"}
        onOpenChange={(open) => setDialog(open ? "segment" : undefined)}
        onSaved={(id) => {
          setDraft(EMPTY_DRAFT);
          setSegmentId(id);
        }}
      />
    </div>
  );
}

interface RowsProps {
  rows: readonly ContactSummary[];
  hrefFor: (id: string) => string;
}

/** Wide screens: a table. Below `lg` the cards are shown instead. */
function ContactsTable({ rows, hrefFor }: RowsProps) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <div className="bg-card hidden overflow-hidden rounded-lg border lg:block">
      <Table>
        <TableCaption className="sr-only">
          {t("contacts.tableLabel")}
        </TableCaption>
        <TableHeader className="bg-muted/60">
          <TableRow>
            <TableHead scope="col">{t("contacts.columns.name")}</TableHead>
            <TableHead scope="col">{t("contacts.columns.contact")}</TableHead>
            <TableHead scope="col">{t("contacts.columns.channel")}</TableHead>
            <TableHead scope="col">{t("contacts.columns.whatsapp")}</TableHead>
            <TableHead scope="col">{t("contacts.columns.created")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id} data-contact-id={row.id}>
              <TableCell className="max-w-56">
                <Link
                  href={hrefFor(row.id)}
                  className="focus-visible:outline-ring block min-h-6 truncate font-medium outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
                >
                  <bdi dir="auto">{contactLabel(row, t("contacts.guest"))}</bdi>
                </Link>
              </TableCell>
              <TableCell>
                <ContactLines {...row} />
              </TableCell>
              <TableCell>
                <ChannelLabel channel={row.channel} />
              </TableCell>
              <TableCell>
                <WhatsAppBadge status={row.whatsappStatus} />
              </TableCell>
              <TableCell>
                <time
                  dateTime={row.createdAt}
                  title={formatDateTime(row.createdAt, i18n.language)}
                  className="text-muted-foreground text-sm whitespace-nowrap"
                >
                  {formatRelativeTime(row.createdAt, i18n.language)}
                </time>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ContactsCards({ rows, hrefFor }: RowsProps) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <ul
      aria-label={t("contacts.listLabel")}
      className="flex flex-col gap-2 lg:hidden"
    >
      {rows.map((row) => (
        <li key={row.id}>
          <Link
            href={hrefFor(row.id)}
            className="bg-card hover:bg-accent/60 focus-visible:outline-ring flex flex-col gap-3 rounded-lg border p-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
          >
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-semibold">
                <bdi dir="auto">{contactLabel(row, t("contacts.guest"))}</bdi>
              </span>
              <WhatsAppBadge status={row.whatsappStatus} />
            </div>
            <ContactLines {...row} />
            <div className="text-muted-foreground flex flex-wrap items-center gap-2 border-t pt-3 text-xs">
              <ChannelLabel channel={row.channel} />
              <time dateTime={row.createdAt} className="ms-auto shrink-0">
                {formatRelativeTime(row.createdAt, i18n.language)}
              </time>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ContactLines({
  phone,
  typedPhone,
  email,
}: Pick<ContactSummary, "phone" | "typedPhone" | "email">) {
  const { t } = useTranslation("dashboard");
  if (!phone && !typedPhone && !email) {
    return (
      <span className="text-muted-foreground text-sm">
        {t("records.notProvided")}
      </span>
    );
  }
  return (
    <div className="flex min-w-0 flex-col text-sm">
      {phone ? (
        <bdi dir="ltr" className="max-w-full self-start truncate">
          {phone}
        </bdi>
      ) : typedPhone ? (
        <TypedPhone phone={typedPhone} />
      ) : null}
      {email ? (
        <bdi
          dir="ltr"
          className="text-muted-foreground max-w-full self-start truncate"
        >
          {email}
        </bdi>
      ) : null}
    </div>
  );
}

/** A number the customer typed: shown as typed, never as a verified one. */
export function TypedPhone({ phone }: { phone: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <span className="flex min-w-0 flex-col">
      <bdi dir="ltr" className="max-w-full self-start truncate text-sm">
        {phone}
      </bdi>
      <span className="text-muted-foreground text-xs">
        {t("inbox.contact.phoneFromVisitor")}
      </span>
    </span>
  );
}

function ChannelLabel({ channel }: { channel: ContactSummary["channel"] }) {
  const { t } = useTranslation("dashboard");
  if (!channel) {
    return <span className="text-muted-foreground text-sm">—</span>;
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <ChannelIcon channel={channel} />
      {t(`inbox.channels.${channel}`)}
    </span>
  );
}

/** Saves a downloaded blob through a temporary link. */
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function ListSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2">
      {Array.from({ length: 6 }, (_, i) => (
        <div
          key={i}
          className="bg-card flex flex-col gap-2 rounded-lg border p-3"
        >
          <Skeleton className="h-5 w-1/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ))}
    </div>
  );
}

function ViewSkeleton() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
