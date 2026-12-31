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
import { Icons } from "@workspace/ui-web/icons";
import { PermissionDenied } from "@workspace/ui-web/permission-denied";

import { pathsConfig } from "~/config/paths";
import { useDebouncedValue } from "~/modules/common/records/use-debounced-value";
import { ConversationsSkeleton } from "~/modules/common/states/skeletons";

import { inbox, InboxApiError, isGone, neverLoaded } from "../lib/api";
import { selectionState, shownSelection, toggleSelected } from "../lib/bulk";
import {
  hidesWaiting,
  joinPages,
  useHeldOrder,
  useOpenRow,
} from "../lib/held-order";
import { handlingStateOf } from "../lib/state";
import { useListFilters } from "../lib/use-list-filters";
import { useNow } from "../lib/use-now";
import { useRecentActivity } from "../lib/use-recent-activity";
import { BulkBar } from "./bulk-bar";
import { ConversationRow } from "./conversation-row";
import { ListEmpty } from "./list-empty";
import { ListHeader } from "./list-header";
import { Notice, RetryButton } from "./notice";
import { useAnnounce } from "./shortcuts";

import type { InboxView } from "../lib/state";
import type { ConversationSummary } from "../lib/types";

const SEARCH_DEBOUNCE_MS = 300;
/** How long rows keep their place after the last move or key in the list. */
const HOLD_ORDER_MS = 5000;

const isWaiting = (row: ConversationSummary) =>
  handlingStateOf(row.status) === "waiting";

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
  const { t } = useTranslation("dashboard");
  const [view, setView] = useState<InboxView>("open");
  const [searchInput, setSearchInput] = useState("");
  const typed = searchInput.trim();
  const search = useDebouncedValue(typed, SEARCH_DEBOUNCE_MS);
  const filters = useListFilters(organizationId, view);
  // Bulk selection (issue #517): checkboxes show while selecting.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const listRef = useRef<HTMLUListElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);

  const countsQuery = useQuery(inbox.queries.counts(organizationId));
  const counts = countsQuery.data?.counts;

  const query = useInfiniteQuery(
    inbox.queries.conversations({
      organizationId,
      view,
      search,
      ...filters.params,
    }),
  );

  const latestRows = useMemo(
    () =>
      joinPages((query.data?.pages ?? []).map((page) => page.conversations)),
    [query.data],
  );
  const listKey = JSON.stringify([view, search, filters.params]);
  // The thread loads it; here it is only read.
  const { data: opened, error: openError } = useQuery({
    ...inbox.queries.conversation(organizationId, selectedId ?? ""),
    enabled: false,
  });
  const { rows: listedRows, keptId } = useOpenRow(latestRows, {
    openId: selectedId,
    open: isGone(openError) ? undefined : opened?.conversation,
    listKey,
    isWholeList:
      view === "open" && search === "" && filters.applied.length === 0,
  });
  // No row changes place while the pointer or the keyboard is at work in the
  // list (#1058): a press opens the row under it, whatever a refresh brings
  // before the release. Opening a row ends that, and so do a few quiet seconds: a
  // pointer or focus left on a row must not hide a new waiting customer.
  const activity = useRecentActivity(HOLD_ORDER_MS);
  const { rows, before, isStale, gone, release } = useHeldOrder(listedRows, {
    listKey,
    isHolding: activity.isActive,
  });
  // What the server lists, without the row kept for the open conversation.
  const ownRows = useMemo(
    () => rows.filter((row) => row.id !== keptId),
    [rows, keptId],
  );
  const isHidingWaiting =
    isStale && hidesWaiting({ rows: ownRows, before }, latestRows, isWaiting);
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
  const rowIds = useMemo(() => ownRows.map((row) => row.id), [ownRows]);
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

  const isLoading = query.isPending || typed !== search;
  const isEmpty = rows.length === 0;

  const paths = pathsConfig.dashboard.organization(organizationSlug);

  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
    menuRef.current?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ListHeader
        organizationId={organizationId}
        currentUserId={currentUserId}
        canManage={canManage}
        view={view}
        onViewChange={setView}
        search={searchInput}
        onSearchChange={setSearchInput}
        filters={filters}
        menuRef={menuRef}
        onSelect={() => setSelecting(true)}
        onOpenHelp={onOpenHelp}
        bulkBar={
          selecting ? (
            <BulkBar
              organizationId={organizationId}
              currentUserId={currentUserId}
              view={view}
              selectedIds={selectedIds}
              selection={selectionState(rowIds, selected)}
              onToggleAll={(checked) =>
                setSelected(checked ? new Set(rowIds) : new Set())
              }
              onDone={() => setSelected(new Set())}
              onCancel={stopSelecting}
            />
          ) : null
        }
      />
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
          {query.error instanceof InboxApiError &&
          query.error.status === 403 ? (
            <PermissionDenied
              title={t("inbox.noAccessTitle")}
              description={t("inbox.noAccessDescription")}
            />
          ) : neverLoaded(query) ? (
            <Notice
              title={t("inbox.listError")}
              description={t("loadError.fix")}
              action={<RetryButton query={query} />}
            />
          ) : isLoading ? (
            <div role="status" aria-label={t("inbox.listLabel")}>
              <ConversationsSkeleton />
            </div>
          ) : isEmpty ? (
            <ListEmpty
              view={view}
              search={search}
              isFiltered={filters.applied.length > 0}
              isFirstUse={counts?.open === 0 && counts.closed === 0}
              agentsHref={paths.agents.index}
              onClear={() => {
                setSearchInput("");
                filters.clear();
              }}
            />
          ) : (
            <>
              <ul
                ref={listRef}
                aria-label={t("inbox.listLabel")}
                className="flex flex-col"
                onKeyDown={(event) => {
                  if (selecting && event.key === "Escape") {
                    stopSelecting();
                    return;
                  }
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
                    href={paths.inbox.conversation(conversation.id)}
                    selected={conversation.id === selectedId}
                    hasLeft={gone.has(conversation.id)}
                    isKept={conversation.id === keptId}
                    onFocusLost={onRowFocusLost}
                    currentUserId={currentUserId}
                    isSelecting={selecting}
                    checked={selected.has(conversation.id)}
                    onCheckedChange={(checked) => {
                      setSelecting(true);
                      setSelected((current) =>
                        toggleSelected(current, conversation.id, checked),
                      );
                    }}
                  />
                ))}
              </ul>
              {hasNextPage ? (
                <div className="p-3">
                  <Button
                    variant="ghost"
                    className="text-muted-foreground w-full"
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
      variant="ghost"
      size="sm"
      className={cn(
        "h-auto w-full py-2 whitespace-normal",
        isWaiting && "bg-warning-tint hover:bg-warning/20",
      )}
      onClick={onUpdate}
    >
      <Icons.ArrowUp aria-hidden />
      {t(isWaiting ? "inbox.order.waiting" : "inbox.order.update")}
    </Button>
  );
}
