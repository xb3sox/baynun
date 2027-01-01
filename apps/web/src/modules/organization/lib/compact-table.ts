/** Below this many rows a settings table drops its filters and pager (#292). */
export const COMPACT_TABLE_ROWS = 10;

interface CompactTableInput {
  /** Rows matching the current filters, from the API. */
  readonly total: number | undefined;
  /** Whether the person narrowed the list (search, filters). */
  readonly isFiltered: boolean;
  /**
   * The shown rows are the previous query's, kept while the next one loads
   * (`keepPreviousData`): the total may still be a filtered one.
   */
  readonly isPlaceholderData?: boolean;
  /** The current page, from 0. */
  readonly pageIndex?: number;
}

/**
 * A short, unfiltered list shows as a plain table: no toolbar, no pager.
 * A filtered one keeps its toolbar so the filter can be cleared, and a stale
 * total or a later page never collapses the table mid-interaction.
 */
export function isCompactTable({
  total,
  isFiltered,
  isPlaceholderData = false,
  pageIndex = 0,
}: CompactTableInput) {
  return (
    total !== undefined &&
    total < COMPACT_TABLE_ROWS &&
    !isFiltered &&
    !isPlaceholderData &&
    pageIndex === 0
  );
}

/** Every row stands on the first page, so a pager would have nothing to turn. */
export function isOnePage({
  total,
  pageIndex,
}: {
  readonly total: number | undefined;
  readonly pageIndex: number;
}) {
  return total !== undefined && total <= COMPACT_TABLE_ROWS && pageIndex === 0;
}
