"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Count } from "@workspace/ui-web/count";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { AppliedFilters, FilterMenu } from "@workspace/ui-web/filter-menu";
import { Icons } from "@workspace/ui-web/icons";

import { SearchField } from "~/modules/common/records/search-field";

import { inbox } from "../lib/api";
import { INBOX_VIEWS, viewCountLabel } from "../lib/state";
import { AvailabilityToggle, useAvailability } from "./availability-toggle";
import { ManageCannedDialog } from "./manage-canned-dialog";
import { ManageLabelsDialog } from "./manage-labels-dialog";
import { ManageSlaDialog } from "./manage-sla-dialog";
import { ManageStatusesDialog } from "./manage-statuses-dialog";
import { TranslationSettings } from "./translation-settings";

import type { InboxView } from "../lib/state";
import type { ListFilters } from "../lib/use-list-filters";

const MAX_SEARCH = 120;

type Dialogs = "labels" | "statuses" | "sla" | "canned" | "translation";

/**
 * Everything above the rows: the title with one "..." menu, the search, one
 * view picker with one Filter button, then what filters the list now. While
 * selecting, `bulkBar` takes the place of the search and the picker, at the
 * same height, so no row moves. A phone folds the search into the title row.
 */
export function ListHeader({
  organizationId,
  currentUserId,
  canManage,
  view,
  onViewChange,
  search,
  onSearchChange,
  filters,
  bulkBar,
  menuRef,
  onSelect,
  onOpenHelp,
}: {
  organizationId: string;
  currentUserId: string | undefined;
  canManage: boolean;
  view: InboxView;
  onViewChange: (view: InboxView) => void;
  search: string;
  onSearchChange: (search: string) => void;
  filters: ListFilters;
  /** Shown while selecting. */
  bulkBar: React.ReactNode;
  menuRef: React.Ref<HTMLButtonElement>;
  onSelect: () => void;
  onOpenHelp: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const [isSearchOpen, setSearchOpen] = useState(false);
  const searchRow = useRef<HTMLDivElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  // A phone keeps the field open while it still narrows the list.
  const isSearching = !bulkBar && (isSearchOpen || search !== "");
  const closeSearch = () => {
    flushSync(() => {
      onSearchChange("");
      setSearchOpen(false);
    });
    searchButton.current?.focus();
  };

  return (
    <div className="flex shrink-0 flex-col border-b px-3 pb-2">
      <div
        className={cn(
          "flex h-12 shrink-0 items-center gap-1 max-md:h-11",
          isSearching && "max-md:sr-only",
        )}
      >
        <h1 className="font-heading type-title min-w-0 flex-1 truncate">
          {t("common:inbox")}
        </h1>
        <ListActions
          organizationId={organizationId}
          currentUserId={currentUserId}
          canManage={canManage}
          menuRef={menuRef}
          isSelecting={Boolean(bulkBar)}
          onSelect={onSelect}
          onOpenHelp={onOpenHelp}
          className={cn(isSearching && "max-md:hidden")}
        >
          {bulkBar ? null : (
            <Button
              ref={searchButton}
              variant="ghost"
              size="icon"
              className="md:hidden"
              aria-label={t("inbox.searchLabel")}
              onClick={() => {
                flushSync(() => setSearchOpen(true));
                searchRow.current?.querySelector("input")?.focus();
              }}
            >
              <Icons.Search aria-hidden />
            </Button>
          )}
        </ListActions>
      </div>
      {bulkBar ?? (
        <>
          <div
            ref={searchRow}
            role="search"
            className={cn(
              "flex items-center gap-1 pb-2",
              isSearching ? "max-md:pt-1" : "max-md:hidden",
            )}
            onKeyDown={(event) => {
              if (event.key === "Escape" && isSearchOpen) closeSearch();
            }}
          >
            <Button
              variant="ghost"
              size="icon"
              className="-ms-2 md:hidden"
              aria-label={t("inbox.search.close")}
              onClick={closeSearch}
            >
              <Icons.ArrowLeft aria-hidden className="rtl:-scale-x-100" />
            </Button>
            <SearchField
              className="flex-1"
              value={search}
              onChange={onSearchChange}
              label={t("inbox.searchLabel")}
              placeholder={t("inbox.searchPlaceholder")}
              maxLength={MAX_SEARCH}
            />
          </div>
          <div className="flex items-center gap-2">
            <ViewPicker
              organizationId={organizationId}
              view={view}
              onChange={onViewChange}
            />
            <ListFilterMenu filters={filters} />
          </div>
        </>
      )}
      <FilterChips filters={filters} />
    </div>
  );
}

/** One button that names the list you are in, and how many it holds. */
function ViewPicker({
  organizationId,
  view,
  onChange,
}: {
  organizationId: string;
  view: InboxView;
  onChange: (view: InboxView) => void;
}) {
  const { t } = useTranslation("dashboard");
  // The same counts as the badge in the menu, so the two never disagree.
  const { data } = useQuery(inbox.queries.counts(organizationId));
  const countOf = (id: InboxView) => {
    const count = data?.counts[id];
    return count === undefined ? null : (
      <Count tone="plain" dir="ltr">
        {viewCountLabel(count)}
      </Count>
    );
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            className="min-w-0 flex-1 justify-start gap-2 px-3"
          >
            <span className="sr-only">{t("inbox.viewsLabel")}: </span>
            <span className="truncate">{t(`inbox.views.${view}`)}</span>{" "}
            {countOf(view)}
            <Icons.ChevronDown
              aria-hidden
              className="text-muted-foreground ms-auto"
            />
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="w-(--anchor-width)">
        <DropdownMenuRadioGroup
          value={view}
          onValueChange={(next: InboxView) => onChange(next)}
        >
          {INBOX_VIEWS.map((id) => (
            <DropdownMenuRadioItem
              key={id}
              value={id}
              closeOnClick
              className="max-md:min-h-11"
            >
              <span className="truncate">{t(`inbox.views.${id}`)}</span>
              <span className="ms-auto">{countOf(id)}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ListFilterMenu({ filters }: { filters: ListFilters }) {
  const { t } = useTranslation(["dashboard", "common"]);
  return (
    <div data-inbox-filter className="contents">
      <FilterMenu
        isIconOnly
        groups={filters.groups}
        value={filters.value}
        onChange={filters.onChange}
        onClear={filters.clear}
        extraCount={filters.isUnreadOnly ? 1 : 0}
        label={t("common:filter")}
        clearLabel={t("common:ui.clearAll")}
        doneLabel={t("common:ui.showResults")}
      >
        <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-sm max-md:min-h-11">
          <Checkbox
            checked={filters.isUnreadOnly}
            onCheckedChange={(on) => filters.setUnreadOnly(on)}
          />
          {t("inbox.filter.unread")}
        </label>
      </FilterMenu>
    </div>
  );
}

/** What is filtering the list now, each with its own way out. */
function FilterChips({ filters }: { filters: ListFilters }) {
  const { t } = useTranslation("common");
  const chips = useRef<HTMLDivElement>(null);
  /** A removed chip hands the focus on: the next one, or the Filter button. */
  const focusAfter = (index: number) =>
    requestAnimationFrame(() => {
      const left =
        chips.current?.querySelectorAll<HTMLElement>("[data-slot=chip]") ?? [];
      const next =
        left[Math.min(index, left.length - 1)] ??
        document.querySelector<HTMLElement>("[data-inbox-filter] button");
      next?.focus();
    });
  return (
    <div ref={chips}>
      <AppliedFilters
        className="pt-2"
        filters={filters.applied.map((filter, index) => ({
          ...filter,
          onRemove: () => {
            filter.onRemove();
            focusAfter(index);
          },
        }))}
        removeLabel={(label) => t("ui.removeFilter", { label })}
        clearLabel={t("ui.clearAll")}
        onClear={() => {
          filters.clear();
          focusAfter(0);
        }}
      />
    </div>
  );
}

/** Your availability, the phone's search button and the one "..." menu. */
function ListActions({
  organizationId,
  currentUserId,
  canManage,
  menuRef,
  isSelecting,
  onSelect,
  onOpenHelp,
  className,
  children,
}: {
  organizationId: string;
  currentUserId: string | undefined;
  canManage: boolean;
  menuRef: React.Ref<HTMLButtonElement>;
  isSelecting: boolean;
  onSelect: () => void;
  onOpenHelp: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  const availability = useAvailability(organizationId, currentUserId);
  const { data: translation } = useQuery(
    inbox.queries.translation(organizationId),
  );
  const canTranslate =
    translation?.available === true && (translation.enabled || canManage);
  const dialogProps = (id: Dialogs) => ({
    organizationId,
    open: dialog === id,
    onOpenChange: (open: boolean) => setDialog(open ? id : null),
  });

  return (
    <div className={cn("flex shrink-0 items-center gap-1", className)}>
      {availability ? <AvailabilityToggle availability={availability} /> : null}
      {children}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={menuRef}
              variant="ghost"
              size="icon-sm"
              className="-me-1 max-md:-me-2"
              aria-label={t("inbox.settingsMenu")}
              title={t("inbox.settingsMenu")}
            >
              <Icons.Ellipsis aria-hidden />
            </Button>
          }
        />
        <DropdownMenuContent
          align="end"
          className="w-60 max-md:**:[[role^=menuitem]]:min-h-11"
        >
          {availability ? (
            <>
              <DropdownMenuCheckboxItem
                className="md:hidden"
                checked={availability.isOnline}
                disabled={availability.isPending}
                onCheckedChange={availability.setOnline}
              >
                <Icons.UserCheck
                  aria-hidden
                  className="text-muted-foreground"
                />
                {t("inbox.teams.available")}
              </DropdownMenuCheckboxItem>
              <DropdownMenuSeparator className="md:hidden" />
            </>
          ) : null}
          {isSelecting ? null : (
            <DropdownMenuItem onClick={onSelect}>
              <Icons.CheckSquare aria-hidden />
              {t("inbox.menu.select")}
            </DropdownMenuItem>
          )}
          {canTranslate ? (
            <DropdownMenuItem onClick={() => setDialog("translation")}>
              <Icons.Languages aria-hidden />
              {t("inbox.menu.translation")}
            </DropdownMenuItem>
          ) : null}
          {canManage ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setDialog("canned")}>
                <Icons.FileText aria-hidden />
                {t("inbox.menu.savedReplies")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDialog("labels")}>
                <Icons.Tag aria-hidden />
                {t("inbox.menu.labels")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDialog("statuses")}>
                <Icons.CircleCheck aria-hidden />
                {t("inbox.menu.statuses")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDialog("sla")}>
                <Icons.ClockFading aria-hidden />
                {t("inbox.sla.manage")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuItem onClick={onOpenHelp}>
            <Icons.Keyboard aria-hidden />
            {t("inbox.shortcuts.open")}
            <DropdownMenuShortcut aria-hidden className="max-md:hidden">
              ?
            </DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {canManage ? (
        <>
          <ManageCannedDialog {...dialogProps("canned")} />
          <ManageLabelsDialog {...dialogProps("labels")} />
          <ManageStatusesDialog {...dialogProps("statuses")} />
          <ManageSlaDialog {...dialogProps("sla")} />
        </>
      ) : null}
      {canTranslate ? (
        <Dialog
          open={dialog === "translation"}
          onOpenChange={(open) => setDialog(open ? "translation" : null)}
        >
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>{t("inbox.menu.translation")}</DialogTitle>
              <DialogDescription className="sr-only">
                {t("inbox.translation.languageLabel")}
              </DialogDescription>
            </DialogHeader>
            <TranslationSettings
              organizationId={organizationId}
              canManage={canManage}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
