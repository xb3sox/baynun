"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Card } from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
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

import { AgentEmptyState } from "~/modules/agents/components/agent-empty-state";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import {
  AgentSelect,
  DateRangeFilter,
  StatusChips,
} from "~/modules/common/records/filters";
import { dayRangeToIso, formatDateTime } from "~/modules/common/records/format";
import { SearchField } from "~/modules/common/records/search-field";
import { SetUpAgentLink } from "~/modules/common/records/set-up-agent-link";
import { useDebouncedValue } from "~/modules/common/records/use-debounced-value";
import { useSelectedParam } from "~/modules/common/records/use-selected-param";
import {
  useAgents,
  useMembers,
} from "~/modules/common/records/use-workspace-lookups";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { ChannelIcon } from "~/modules/inbox/components/conversation-meta";
import { ContactInitial } from "~/modules/inbox/components/conversation-row";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { leads } from "../lib/api";
import { LEAD_STATUSES, leadLabel, leadPreview } from "../lib/state";
import { LeadSheet } from "./lead-sheet";
import { LeadStatusBadge } from "./lead-status";

import type { LeadFilters } from "../lib/api";
import type { LeadStatus } from "../lib/state";
import type { LeadSummary } from "../lib/types";

const SEARCH_DEBOUNCE_MS = 300;

export function LeadsView() {
  const { activeOrganization } = useActiveOrganization();
  if (!activeOrganization) return <ViewSkeleton />;
  return (
    <Leads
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
  const [status, setStatus] = useState<LeadStatus | undefined>();
  const [agentId, setAgentId] = useState<string | undefined>();
  const [searchInput, setSearchInput] = useState("");
  const [range, setRange] = useState({ from: "", to: "" });
  const typed = searchInput.trim();
  const search = useDebouncedValue(typed, SEARCH_DEBOUNCE_MS);

  const { agents, nameOf: agentName } = useAgents(organizationId);
  const { members, ready: membersReady } = useMembers(organizationId);
  const selection = useSelectedParam("lead");

  const filters: LeadFilters = useMemo(
    () => ({ status, agentId, search, ...dayRangeToIso(range.from, range.to) }),
    [status, agentId, search, range],
  );
  const hasFilters = Boolean(
    status || agentId || typed || range.from || range.to,
  );

  const query = useInfiniteQuery(leads.queries.list(organizationId, filters));
  const rows = useMemo(
    () => (query.data?.pages ?? []).flatMap((page) => page.leads),
    [query.data],
  );
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  const isLoading = query.isPending || typed !== search;

  const clearFilters = () => {
    setStatus(undefined);
    setAgentId(undefined);
    setSearchInput("");
    setRange({ from: "", to: "" });
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title={t("leads.title")}
        description={t("leads.description")}
      />

      {(hasFilters || rows.length > 0 || typed !== search) && (
        <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
            <SearchField
              maxLength={120}
              className="flex-1 sm:max-w-xs"
              value={searchInput}
              onChange={setSearchInput}
              label={t("leads.searchLabel")}
              placeholder={t("leads.searchPlaceholder")}
            />
            <AgentSelect
              agents={agents}
              value={agentId}
              onChange={setAgentId}
            />
            <DateRangeFilter
              from={range.from}
              to={range.to}
              onChange={setRange}
            />
            {hasFilters ? (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                <Icons.X aria-hidden />
                {t("records.clearFilters")}
              </Button>
            ) : null}
          </div>
          <StatusChips
            statuses={LEAD_STATUSES}
            value={status}
            onChange={setStatus}
            label={t("leads.statusFilterLabel")}
            labelOf={(s) => t(`leads.status.${s}`)}
          />
        </Card>
      )}

      {query.isError ? (
        <AgentEmptyState
          icon={<Icons.TriangleAlert />}
          title={t("leads.listError")}
          description={t("loadError.fix")}
        >
          <Button variant="outline" onClick={() => void query.refetch()}>
            {t("records.retry")}
          </Button>
        </AgentEmptyState>
      ) : isLoading ? (
        <ListSkeleton label={t("leads.loading")} />
      ) : rows.length === 0 ? (
        hasFilters ? (
          <AgentEmptyState
            icon={<Icons.Filter />}
            title={t("leads.emptyFilteredTitle")}
            description={t("leads.emptyFilteredDescription")}
          >
            <Button variant="outline" onClick={clearFilters}>
              {t("records.clearFilters")}
            </Button>
          </AgentEmptyState>
        ) : (
          <AgentEmptyState
            icon={<Icons.UsersRound />}
            title={t("leads.emptyTitle")}
            description={t("leads.emptyDescription")}
          >
            <SetUpAgentLink organizationSlug={organizationSlug} />
          </AgentEmptyState>
        )
      ) : (
        <>
          <LeadsTable
            rows={rows}
            hrefFor={(id) => selection.hrefFor(id)}
            selectedId={selection.selected}
            agentName={agentName}
          />
          <LeadsCards
            rows={rows}
            hrefFor={(id) => selection.hrefFor(id)}
            selectedId={selection.selected}
            agentName={agentName}
          />
          {hasNextPage ? (
            <Button
              variant="outline"
              className="self-center"
              disabled={isFetchingNextPage}
              onClick={() => void fetchNextPage()}
            >
              {isFetchingNextPage
                ? t("records.loadingMore")
                : t("records.loadMore")}
            </Button>
          ) : null}
        </>
      )}

      <LeadSheet
        organizationId={organizationId}
        organizationSlug={organizationSlug}
        leadId={selection.selected}
        agentName={agentName}
        members={members}
        membersReady={membersReady}
        onClose={selection.close}
      />
    </div>
  );
}

interface RowsProps {
  rows: readonly LeadSummary[];
  hrefFor: (id: string) => string;
  selectedId: string | undefined;
  agentName: (id: string) => string | undefined;
}

/**
 * Wide screens: a real table on one surface, its rows Mirsal tiles (#694):
 * inset, no hairlines, the open lead the one indigo-tinted row; ≤ 56 px.
 * Below `lg` the tile list below is shown instead.
 */
function LeadsTable({ rows, hrefFor, selectedId, agentName }: RowsProps) {
  const { t, i18n } = useTranslation("dashboard");
  const router = useRouter();
  const cell =
    "py-1.5 transition-colors duration-(--duration-micro) group-hover/row:bg-muted group-data-[state=selected]/row:bg-accent first:rounded-s-lg last:rounded-e-lg";
  return (
    <Card className="hidden p-1.5 lg:block">
      <Table className="border-separate border-spacing-y-0.5">
        <TableCaption className="sr-only">{t("leads.tableLabel")}</TableCaption>
        <TableHeader className="[&_tr]:border-0">
          <TableRow className="hover:bg-transparent">
            {(
              [
                t("leads.fields.name"),
                t("leads.columns.contact"),
                t("leads.fields.interest"),
                t("leads.columns.sourceAgent"),
                t("leads.fields.status"),
                t("leads.fields.created"),
              ] as const
            ).map((label) => (
              <TableHead
                key={label}
                scope="col"
                className="text-muted-foreground h-9 text-xs"
              >
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((lead) => {
            const preview = leadPreview(lead);
            const label = leadLabel(lead, t("leads.guest"));
            const selected = lead.id === selectedId;
            return (
              <TableRow
                key={lead.id}
                data-lead-id={lead.id}
                data-state={selected ? "selected" : undefined}
                className="group/row cursor-pointer border-0 hover:bg-transparent data-[state=selected]:bg-transparent"
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest("a,button")) return;
                  router.push(hrefFor(lead.id), { scroll: false });
                }}
              >
                <TableCell className={cn(cell, "max-w-56")}>
                  <div className="flex min-w-0 items-center gap-3">
                    <LeadInitial name={label} selected={selected} />
                    <div className="flex min-w-0 flex-col">
                      <Link
                        href={hrefFor(lead.id)}
                        scroll={false}
                        dir="auto"
                        className="focus-visible:outline-ring block min-h-6 w-fit max-w-full min-w-6 truncate font-medium outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
                      >
                        {label}
                      </Link>
                      {lead.company ? (
                        <span className="text-muted-foreground block truncate text-xs">
                          <bdi>{lead.company}</bdi>
                        </span>
                      ) : null}
                    </div>
                  </div>
                </TableCell>
                <TableCell className={cn(cell, "max-w-52")}>
                  <ContactLines phone={lead.phone} email={lead.email} />
                </TableCell>
                <TableCell className={cn(cell, "max-w-64 whitespace-normal")}>
                  {preview ? (
                    <span className="line-clamp-2 text-sm">
                      <bdi>{preview}</bdi>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">
                      {t("records.notProvided")}
                    </span>
                  )}
                </TableCell>
                <TableCell className={cell}>
                  <div className="flex flex-col">
                    <ChannelLabel channel={lead.source} />
                    <span className="text-muted-foreground text-xs">
                      {agentName(lead.agentId)}
                    </span>
                  </div>
                </TableCell>
                <TableCell className={cell}>
                  <LeadStatusBadge status={lead.status} />
                </TableCell>
                <TableCell className={cell}>
                  <time
                    dateTime={lead.createdAt}
                    title={formatDateTime(lead.createdAt, i18n.language)}
                    className="text-muted-foreground text-sm whitespace-nowrap"
                  >
                    {formatRelativeTime(lead.createdAt, i18n.language)}
                  </time>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Card>
  );
}

/**
 * Narrow screens: the same tiles as a list on one surface; the whole tile
 * opens the sheet. The name truncates and the status pill never clips.
 */
function LeadsCards({ rows, hrefFor, selectedId, agentName }: RowsProps) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <Card className="p-1.5 lg:hidden">
      <ul aria-label={t("leads.listLabel")} className="flex flex-col gap-0.5">
        {rows.map((lead) => {
          const preview = leadPreview(lead);
          const label = leadLabel(lead, t("leads.guest"));
          const selected = lead.id === selectedId;
          return (
            <li key={lead.id}>
              <Link
                href={hrefFor(lead.id)}
                scroll={false}
                data-lead-id={lead.id}
                aria-current={selected ? "true" : undefined}
                className="hover:bg-muted focus-visible:outline-ring aria-[current=true]:bg-accent flex min-w-0 items-start gap-3 rounded-lg px-2.5 py-2.5 transition-colors duration-(--duration-micro) outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
              >
                <LeadInitial name={label} selected={selected} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex min-w-0 flex-1">
                      <span
                        dir="auto"
                        className="min-w-0 truncate text-sm font-medium"
                      >
                        {label}
                      </span>
                    </span>
                    <LeadStatusBadge status={lead.status} />
                  </div>
                  {preview ? (
                    <p className="text-muted-foreground flex min-w-0 text-xs">
                      <span dir="auto" className="min-w-0 truncate">
                        {preview}
                      </span>
                    </p>
                  ) : null}
                  <div className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
                    <ChannelIcon channel={lead.source} />
                    <span className="min-w-0 truncate">
                      {agentName(lead.agentId)}
                    </span>
                    <time
                      dateTime={lead.createdAt}
                      className="ms-auto shrink-0"
                    >
                      {formatRelativeTime(lead.createdAt, i18n.language)}
                    </time>
                  </div>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** The lead's initial on the indigo tile the inbox uses; card on the open row. */
function LeadInitial({ name, selected }: { name: string; selected: boolean }) {
  // Decorative: the name beside it already labels the row or link.
  return (
    <span aria-hidden className="contents">
      <ContactInitial
        name={name}
        className={cn(
          "size-9 shrink-0",
          selected && "[&_[data-slot=avatar-fallback]]:bg-card",
        )}
      />
    </span>
  );
}

function ContactLines({
  phone,
  email,
}: {
  phone: string | null;
  email: string | null;
}) {
  const { t } = useTranslation("dashboard");
  if (!phone && !email) {
    return (
      <span className="text-muted-foreground text-sm">
        {t("records.notProvided")}
      </span>
    );
  }
  return (
    <div className="flex min-w-0 flex-col text-sm">
      {phone ? (
        <bdi dir="ltr" className="truncate text-start">
          {phone}
        </bdi>
      ) : null}
      {email ? (
        <bdi dir="ltr" className="text-muted-foreground truncate text-start">
          {email}
        </bdi>
      ) : null}
    </div>
  );
}

function ChannelLabel({ channel }: { channel: LeadSummary["source"] }) {
  const { t } = useTranslation("dashboard");
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <ChannelIcon channel={channel} />
      {t(`inbox.channels.${channel}`)}
    </span>
  );
}

function ListSkeleton({ label }: { label: string }) {
  return (
    <Card role="status" aria-label={label} className="flex flex-col p-1.5">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-2.5 py-2">
          <Skeleton className="size-9 shrink-0 rounded-lg" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <Skeleton className="h-5 w-16 shrink-0 rounded-xl" />
        </div>
      ))}
    </Card>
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
