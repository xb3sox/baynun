"use client";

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
  /** Buttons after the filter: columns, export. */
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
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex flex-wrap items-center gap-2">
        {views ? <div className="min-w-0 max-md:w-full">{views}</div> : null}
        {search ? (
          <SearchField {...search} className="flex-1 md:max-w-80 md:min-w-56" />
        ) : null}
        {hasFilter ? (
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
        ) : null}
        {children ? (
          <div className="flex items-center gap-2 md:ms-auto">{children}</div>
        ) : null}
      </div>
      <AppliedFilters
        filters={[...applied, ...extraApplied]}
        removeLabel={(label) => t("ui.removeFilter", { label })}
        clearLabel={t("ui.clearAll")}
        onClear={clear}
      />
    </div>
  );
}

export type { FilterGroup, FilterValue };
