"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";

import { inbox } from "../lib/api";
import { selectionState, shownSelection, toggleSelected } from "../lib/bulk";
import { hidesWaiting, joinPages, useHeldOrder } from "../lib/held-order";
import { handlingStateOf, INBOX_VIEWS, viewCountLabel } from "../lib/state";
import { useNow } from "../lib/use-now";
import { useRecentActivity } from "../lib/use-recent-activity";
import { AvailabilityToggle } from "./availability-toggle";
import { BulkBar } from "./bulk-bar";
import { ConversationRow } from "./conversation-row";
import { LabelChip } from "./label-chip";
import { ManageLabelsDialog } from "./manage-labels-dialog";
import { ManageSlaDialog } from "./manage-sla-dialog";
import { ManageStatusesDialog } from "./manage-statuses-dialog";
import { Notice } from "./notice";
import { useAnnounce } from "./shortcuts";
import { TranslationSettings } from "./translation-settings";

import type { InboxView } from "../lib/state";
import type { ConversationSummary } from "../lib/types";

const SEARCH_DEBOUNCE_MS = 300;
/** How long rows keep their place after the last move or key in the list. */
const HOLD_ORDER_MS = 5000;

const isWaiting = (row: ConversationSummary) =>
  handlingStateOf(row.status) === "waiting";

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function onListKeyDown(event: React.KeyboardEvent<HTMLUListElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const links = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>("a[href]"),
  );
  const index = links.indexOf(document.activeElement as HTMLElement);
  if (index === -1) return;
  const next = links[index + (event.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

const ALL_LABELS = "all";
const ALL_TEAMS = "all";
const ALL_STATUSES = "all";
/** Filter selects share one row and wrap two-up on a phone. */
const FILTER_SELECT = "w-full min-w-0";

export function ConversationList({
  organizationId,
  organizationSlug,
  selectedId,
  currentUserId,
  canManage,
  onOpenHelp,
}: {
  organizationId: string;
  organizationSlug: string;
  selectedId: string | undefined;
  currentUserId: string | undefined;
  canManage: boolean;
  onOpenHelp: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const [view, setView] = useState<InboxView>("open");
  const [searchInput, setSearchInput] = useState("");
  const typed = searchInput.trim();
  const search = useDebouncedValue(typed, SEARCH_DEBOUNCE_MS);
  const [labelId, setLabelId] = useState(ALL_LABELS);
  const [teamId, setTeamId] = useState(ALL_TEAMS);
  const [statusId, setStatusId] = useState(ALL_STATUSES);
  const [manageOpen, setManageOpen] = useState(false);
  const [slaOpen, setSlaOpen] = useState(false);
  const [manageStatusesOpen, setManageStatusesOpen] = useState(false);
  // Bulk selection (issue #517): checkboxes show while selecting.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const listRef = useRef<HTMLUListElement>(null);

  const labelsQuery = useQuery(inbox.queries.labels(organizationId));
  const labels = labelsQuery.data?.labels ?? [];
  // View counts (#288): the same aggregate that feeds the nav badge drives
  // the chip counts, so the two never disagree.
  const countsQuery = useQuery(inbox.queries.counts(organizationId));
  const counts = countsQuery.data?.counts;
  // A deleted label must not keep filtering the list to nothing.
  const activeLabelId =
    labelId !== ALL_LABELS && labels.some((label) => label.id === labelId)
      ? labelId
      : undefined;
  // Teams (issue #478): a removed team must not keep filtering either.
  const teamsQuery = useQuery(inbox.queries.teams(organizationId));
  const teams = teamsQuery.data?.teams ?? [];
  const activeTeamId =
    teamId !== ALL_TEAMS && teams.some((team) => team.id === teamId)
      ? teamId
      : undefined;
  // Custom statuses (issue #518): a deleted one must not keep filtering.
  const statusesQuery = useQuery(inbox.queries.customStatuses(organizationId));
  const statuses = statusesQuery.data?.customStatuses ?? [];
  const activeStatusId =
    statusId !== ALL_STATUSES && statuses.some((row) => row.id === statusId)
      ? statusId
      : undefined;
  const isFiltered = Boolean(activeLabelId || activeTeamId || activeStatusId);

  const query = useInfiniteQuery(
    inbox.queries.conversations({
      organizationId,
      view,
      search,
      labelId: activeLabelId,
      teamId: activeTeamId,
      customStatusId: activeStatusId,
    }),
  );

  const latestRows = useMemo(
    () =>
      joinPages((query.data?.pages ?? []).map((page) => page.conversations)),
    [query.data],
  );
  const listKey = `${view}|${search}|${activeLabelId}|${activeTeamId}|${activeStatusId}`;
  // No row changes place while the pointer or the keyboard is at work in the
  // list (#1058): a press opens the row under it, whatever a refresh brings
  // before the release. Opening a row ends that, and so do a few quiet seconds: a
  // pointer or focus left on a row must not hide a new waiting customer.
  const activity = useRecentActivity(HOLD_ORDER_MS);
  const { rows, before, isStale, gone, release } = useHeldOrder(latestRows, {
    listKey,
    isHolding: activity.isActive,
  });
  const isHidingWaiting =
    isStale && hidesWaiting({ rows, before }, latestRows, isWaiting);
  const focusFirstRow = useCallback(
    () => listRef.current?.querySelector<HTMLElement>("a[href]")?.focus(),
    [],
  );
  // The focused row left the list: go on with the next one still there.
  const onRowFocusLost = useCallback((following: string[]) => {
    requestAnimationFrame(() => {
      const links = Array.from(
        listRef.current?.querySelectorAll<HTMLElement>("a[href]") ?? [],
      );
      if (document.activeElement !== document.body) return;
      const next = links.find((link) =>
        following.includes(link.dataset.conversationId ?? ""),
      );
      (next ?? links.at(-1))?.focus();
    });
  }, []);
  const now = useNow();
  const announce = useAnnounce();
  useEffect(() => {
    if (!isStale) return;
    announce(
      t(isHidingWaiting ? "inbox.order.waitingChanged" : "inbox.order.changed"),
    );
  }, [isStale, isHidingWaiting, announce, t]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  const rowIds = useMemo(() => rows.map((row) => row.id), [rows]);
  const selectedIds = shownSelection(rowIds, selected);

  // Another view or filter shows other conversations: start over.
  const [selectionKey, setSelectionKey] = useState(listKey);
  if (selectionKey !== listKey) {
    setSelectionKey(listKey);
    setSelected(new Set());
  }

  // Going back from a thread (narrow screens) must not drop keyboard focus.
  const previousSelected = useRef<string | undefined>(undefined);
  useEffect(() => {
    const previous = previousSelected.current;
    previousSelected.current = selectedId;
    if (selectedId || !previous) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-conversation-id="${previous}"]`)
      ?.focus();
  }, [selectedId]);

  const isSearching = search.length > 0;
  const isLoading = query.isPending || typed !== search;
  const isEmpty = rows.length === 0;

  const activeFilters = [activeTeamId, activeStatusId, activeLabelId].filter(
    Boolean,
  ).length;
  const viewLabel = (id: InboxView) => {
    const count = counts?.[id];
    return count === undefined
      ? t(`inbox.views.${id}`)
      : t(`inbox.viewCounts.${id}`, { count: viewCountLabel(count) });
  };

  const clearFiltersButton = (
    <Button
      variant="outline"
      onClick={() => {
        setSearchInput("");
        setLabelId(ALL_LABELS);
        setTeamId(ALL_TEAMS);
        setStatusId(ALL_STATUSES);
      }}
    >
      {t("records.clearFilters")}
    </Button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* List header (#288, Mirsal #271): the h1 with one settings menu,
          then search, view chips and one row of filters. Admin tools live
          in the menu so the rows start high on a phone. */}
      <div className="flex flex-col gap-2 px-3 pt-3 pb-2">
        <div className="flex items-center gap-1 ps-1">
          <h1 className="font-heading min-w-0 flex-1 truncate text-lg leading-normal font-semibold tracking-tight">
            {t("common:inbox")}
          </h1>
          <Button
            variant={selecting ? "secondary" : "ghost"}
            size="icon-sm"
            aria-pressed={selecting}
            aria-label={t("inbox.bulk.select")}
            title={t("inbox.bulk.selectLabel")}
            onClick={() => {
              setSelecting((on) => !on);
              setSelected(new Set());
            }}
          >
            <Icons.CheckSquare aria-hidden />
          </Button>
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("inbox.translation.languageLabel")}
                  title={t("inbox.translation.languageLabel")}
                >
                  <Icons.Languages aria-hidden />
                </Button>
              }
            />
            <PopoverContent align="end" className="w-72">
              <TranslationSettings
                organizationId={organizationId}
                canManage={canManage}
              />
            </PopoverContent>
          </Popover>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("inbox.settingsMenu")}
                  title={t("inbox.settingsMenu")}
                >
                  <Icons.Settings2 aria-hidden />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-52">
              {canManage ? (
                <>
                  <DropdownMenuItem onClick={() => setManageOpen(true)}>
                    <Icons.Tag aria-hidden />
                    {t("inbox.labels.manage")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setManageStatusesOpen(true)}>
                    <Icons.CircleCheck aria-hidden />
                    {t("inbox.tickets.manageStatuses")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setSlaOpen(true)}>
                    <Icons.ClockFading aria-hidden />
                    {t("inbox.sla.manage")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              <DropdownMenuItem onClick={onOpenHelp}>
                <Icons.Keyboard aria-hidden />
                {t("inbox.shortcuts.open")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Icons.Search
              aria-hidden
              className="text-muted-foreground pointer-events-none absolute inset-y-0 start-3 my-auto size-4"
            />
            <Input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t("inbox.searchPlaceholder")}
              aria-label={t("inbox.searchLabel")}
              className="ps-9"
              maxLength={120}
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Select
            items={INBOX_VIEWS.map((id) => ({
              value: id,
              label: viewLabel(id),
            }))}
            value={view}
            onValueChange={(next) => setView(next ?? "open")}
          >
            <SelectTrigger
              size="sm"
              className="min-w-0 flex-1 font-medium"
              aria-label={t("inbox.viewsLabel")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              {INBOX_VIEWS.map((id) => (
                <SelectItem key={id} value={id}>
                  {viewLabel(id)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {teams.length + statuses.length + labels.length > 0 ? (
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    variant={activeFilters > 0 ? "secondary" : "outline"}
                    size="icon-sm"
                    aria-label={t("inbox.labels.filterLabel")}
                  >
                    <Icons.ListFilter aria-hidden />
                  </Button>
                }
              />
              <PopoverContent align="end" className="flex w-64 flex-col gap-2">
                {teams.length > 0 ? (
                  <Select
                    items={[
                      { value: ALL_TEAMS, label: t("inbox.teams.filterAll") },
                      ...teams.map((team) => ({
                        value: team.id,
                        label: team.name,
                      })),
                    ]}
                    value={activeTeamId ?? ALL_TEAMS}
                    onValueChange={(next) => setTeamId(next ?? ALL_TEAMS)}
                  >
                    <SelectTrigger
                      size="sm"
                      className={FILTER_SELECT}
                      aria-label={t("inbox.teams.filterLabel")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start">
                      <SelectItem value={ALL_TEAMS}>
                        {t("inbox.teams.filterAll")}
                      </SelectItem>
                      {teams.map((team) => (
                        <SelectItem key={team.id} value={team.id}>
                          <span dir="auto">{team.name}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                {statuses.length > 0 ? (
                  <Select
                    items={[
                      {
                        value: ALL_STATUSES,
                        label: t("inbox.tickets.statusFilterAll"),
                      },
                      ...statuses.map((row) => ({
                        value: row.id,
                        label: row.name,
                      })),
                    ]}
                    value={activeStatusId ?? ALL_STATUSES}
                    onValueChange={(next) => setStatusId(next ?? ALL_STATUSES)}
                  >
                    <SelectTrigger
                      size="sm"
                      className={FILTER_SELECT}
                      aria-label={t("inbox.tickets.statusFilterLabel")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start">
                      <SelectItem value={ALL_STATUSES}>
                        {t("inbox.tickets.statusFilterAll")}
                      </SelectItem>
                      {statuses.map((row) => (
                        <SelectItem key={row.id} value={row.id}>
                          <LabelChip name={row.name} color={row.color} />
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
                {labels.length > 0 ? (
                  <Select
                    items={[
                      { value: ALL_LABELS, label: t("inbox.labels.filterAll") },
                      ...labels.map((label) => ({
                        value: label.id,
                        label: label.name,
                      })),
                    ]}
                    value={activeLabelId ?? ALL_LABELS}
                    onValueChange={(next) => setLabelId(next ?? ALL_LABELS)}
                  >
                    <SelectTrigger
                      size="sm"
                      className={FILTER_SELECT}
                      aria-label={t("inbox.labels.filterLabel")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start">
                      <SelectItem value={ALL_LABELS}>
                        {t("inbox.labels.filterAll")}
                      </SelectItem>
                      {labels.map((label) => (
                        <SelectItem key={label.id} value={label.id}>
                          <LabelChip name={label.name} color={label.color} />
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
              </PopoverContent>
            </Popover>
          ) : null}
        </div>
        <AvailabilityToggle
          organizationId={organizationId}
          currentUserId={currentUserId}
        />
      </div>

      {selecting ? (
        <BulkBar
          organizationId={organizationId}
          currentUserId={currentUserId}
          selectedIds={selectedIds}
          selection={selectionState(rowIds, selected)}
          onToggleAll={(checked) =>
            setSelected(checked ? new Set(rowIds) : new Set())
          }
          onDone={() => setSelected(new Set())}
        />
      ) : null}
      <div
        className="flex min-h-0 flex-1 flex-col"
        onPointerDown={activity.touch}
        onPointerMove={activity.touch}
        onWheel={activity.touch}
        onPointerLeave={(event) => {
          // A finger leaves when it lifts, before the click it makes.
          if (event.pointerType === "mouse") activity.stop();
        }}
        onFocus={(event) => {
          if (event.target.matches(":focus-visible")) activity.touch();
        }}
      >
        <div className="relative min-h-0 flex-1 overflow-y-auto">
          {query.isError ? (
            <Notice
              title={t("inbox.listError")}
              description={t("loadError.fix")}
              action={
                <Button variant="outline" onClick={() => void query.refetch()}>
                  {t("inbox.retry")}
                </Button>
              }
            />
          ) : isLoading ? (
            <ListSkeleton label={t("inbox.listLabel")} />
          ) : isEmpty ? (
            isSearching ? (
              <Notice
                title={t("inbox.emptySearchTitle")}
                description={t("inbox.emptySearchDescription", {
                  query: search,
                })}
                action={clearFiltersButton}
              />
            ) : (
              <Notice
                title={t(
                  view === "waiting" && !isFiltered
                    ? "inbox.emptyWaitingTitle"
                    : "inbox.emptyTitle",
                )}
                description={
                  activeLabelId
                    ? t("inbox.labels.emptyFiltered")
                    : activeTeamId
                      ? t("inbox.teams.emptyFiltered")
                      : activeStatusId
                        ? t("inbox.tickets.statusEmptyFiltered")
                        : t(`inbox.empty.${view}`)
                }
                action={isFiltered ? clearFiltersButton : undefined}
              />
            )
          ) : (
            <>
              <ul
                ref={listRef}
                aria-label={t("inbox.listLabel")}
                className="flex flex-col gap-0.5 py-2"
                onKeyDown={(event) => {
                  activity.touch();
                  onListKeyDown(event);
                }}
                onClick={(event) => {
                  if ((event.target as Element).closest("a[href]")) {
                    activity.stop();
                  }
                }}
              >
                {rows.map((conversation) => (
                  <ConversationRow
                    key={conversation.id}
                    conversation={conversation}
                    now={now}
                    href={pathsConfig.dashboard
                      .organization(organizationSlug)
                      .inbox.conversation(conversation.id)}
                    selected={conversation.id === selectedId}
                    hasLeft={gone.has(conversation.id)}
                    onFocusLost={onRowFocusLost}
                    checked={selected.has(conversation.id)}
                    onCheckedChange={
                      selecting
                        ? (checked) =>
                            setSelected((current) =>
                              toggleSelected(current, conversation.id, checked),
                            )
                        : undefined
                    }
                  />
                ))}
              </ul>
              {hasNextPage ? (
                <div className="p-3">
                  <Button
                    variant="outline"
                    className="w-full"
                    disabled={isFetchingNextPage}
                    onClick={() => void fetchNextPage()}
                  >
                    {isFetchingNextPage
                      ? t("inbox.loadingMore")
                      : t("inbox.loadMore")}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
        {isStale && !isLoading && !query.isError ? (
          // Under the list: it covers no row and moves none.
          <div className="border-t p-2">
            <UpdateOrderButton
              isWaiting={isHidingWaiting}
              onUpdate={() => {
                // The rows must have moved before one takes the focus.
                flushSync(() => {
                  activity.stop();
                  release();
                });
                focusFirstRow();
              }}
              onFocusLost={focusFirstRow}
            />
          </div>
        ) : null}
      </div>
      {canManage ? (
        <>
          <ManageLabelsDialog
            organizationId={organizationId}
            open={manageOpen}
            onOpenChange={setManageOpen}
          />
          <ManageSlaDialog
            organizationId={organizationId}
            open={slaOpen}
            onOpenChange={setSlaOpen}
          />
          <ManageStatusesDialog
            organizationId={organizationId}
            open={manageStatusesOpen}
            onOpenChange={setManageStatusesOpen}
          />
        </>
      ) : null}
    </div>
  );
}

function UpdateOrderButton({
  isWaiting,
  onUpdate,
  onFocusLost,
}: {
  isWaiting: boolean;
  onUpdate: () => void;
  /** The list caught up by itself while this button had the focus. */
  onFocusLost: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (button && button === document.activeElement) {
        requestAnimationFrame(onFocusLost);
      }
    };
  }, [onFocusLost]);
  return (
    <Button
      ref={ref}
      variant="outline"
      size="sm"
      className={cn(
        "h-auto w-full py-2 whitespace-normal",
        isWaiting && "border-warning bg-warning-tint",
      )}
      onClick={onUpdate}
    >
      <Icons.ArrowUp aria-hidden />
      {t(isWaiting ? "inbox.order.waiting" : "inbox.order.update")}
    </Button>
  );
}

function ListSkeleton({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="flex flex-col gap-0.5 py-2"
    >
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className="flex min-h-22 gap-3 border-b px-4 py-3">
          <Skeleton className="size-9 shrink-0 rounded-lg" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}
