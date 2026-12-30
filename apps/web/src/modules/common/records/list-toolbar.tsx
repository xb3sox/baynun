"use client";

import { useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  AppliedFilters,
  FilterMenu,
  removeFilter,
} from "@workspace/ui-web/filter-menu";

import { SearchField } from "./search-field";

import type {
  AppliedFilter,
  FilterGroup,
  FilterValue,
} from "@workspace/ui-web/filter-menu";

interface ListToolbarProps {
  readonly search?: {
    readonly value: string;
    readonly onChange: (value: string) => void;
    /** What it looks through: "Search contacts". */
    readonly label: string;
    /** What to type, when it says more than the label: "Name, phone, email". */
    readonly placeholder?: string;
    readonly maxLength?: number;
  };
  /** Views of the list, before the search: `Segmented`, a saved view. */
  readonly views?: React.ReactNode;
  readonly groups?: readonly FilterGroup[];
  readonly filters?: FilterValue;
  readonly onFiltersChange?: (value: FilterValue) => void;
  /** Filters outside `groups`, such as a date range: control and chips. */
  readonly extraFilters?: React.ReactNode;
  readonly extraApplied?: readonly AppliedFilter[];
  readonly onClear?: () => void;
  /**
   * Buttons at the end of the line: columns, export, "Save as segment". On a
   * phone they get a line of their own.
   */
  readonly children?: React.ReactNode;
  readonly className?: string;
}

const NO_FILTERS: FilterValue = {};

/**
 * The line above every list: views, search, one Filter button. What filters
 * the list now shows under it as chips. On a phone the search and the filter
 * share a line and the views sit above.
 */
export function ListToolbar({
  search,
  views,
  groups = [],
  filters = NO_FILTERS,
  onFiltersChange,
  extraFilters,
  extraApplied = [],
  onClear,
  children,
  className,
}: ListToolbarProps) {
  const { t } = useTranslation("common");
  const change = (next: FilterValue) => onFiltersChange?.(next);
  const clear = onClear ?? (() => change({}));
  const hasFilter = groups.length > 0 || Boolean(extraFilters);
  const chips = useRef<HTMLDivElement>(null);
  const filterButton = useRef<HTMLDivElement>(null);

  /** A removed chip hands the focus on: the next one, or the Filter button. */
  const focusAfter = (index: number) =>
    requestAnimationFrame(() => {
      const left =
        chips.current?.querySelectorAll<HTMLElement>("[data-slot=chip]");
      const next =
        left?.[Math.min(index, left.length - 1)] ??
        filterButton.current?.querySelector("button");
      next?.focus();
    });

  const applied: AppliedFilter[] = groups.flatMap((group) =>
    (filters[group.key] ?? []).map((value) => {
      const option = group.options.find((item) => item.value === value);
      return {
        key: `${group.key}-${value}`,
        label: `${group.label}: ${option?.label ?? value}`,
        onRemove: () => change(removeFilter(filters, group.key, value)),
      };
    }),
  );

  return (
    <div
      className={cn("flex flex-wrap items-center gap-x-2 gap-y-3", className)}
    >
      {views ? <div className="min-w-0 max-md:w-full">{views}</div> : null}
      {search ? (
        <SearchField {...search} className="flex-1 md:max-w-80 md:min-w-56" />
      ) : null}
      {hasFilter ? (
        <div ref={filterButton} className="contents">
          <FilterMenu
            groups={groups}
            value={filters}
            onChange={change}
            onClear={clear}
            extraCount={extraApplied.length}
            label={t("filter")}
            clearLabel={t("ui.clearAll")}
            doneLabel={t("ui.showResults")}
          >
            {extraFilters}
          </FilterMenu>
        </div>
      ) : null}
      {children ? (
        // On a phone it follows the chips: first the rules, then what to do.
        <div className="flex flex-wrap items-center gap-2 max-md:order-last max-md:w-full md:ms-auto">
          {children}
        </div>
      ) : null}
      <div ref={chips} className="w-full empty:hidden">
        <AppliedFilters
          filters={[...applied, ...extraApplied].map((filter, index) => ({
            ...filter,
            onRemove: () => {
              filter.onRemove();
              focusAfter(index);
            },
          }))}
          removeLabel={(label) => t("ui.removeFilter", { label })}
          clearLabel={t("ui.clearAll")}
          onClear={() => {
            clear();
            focusAfter(0);
          }}
        />
      </div>
    </div>
  );
}

export type { FilterGroup, FilterValue };
