/** Below this many rows a settings table drops its filters and pager (#292). */
export const COMPACT_TABLE_ROWS = 10;

interface CompactTableInput {
  /** Rows matching the current filters, from the API. */
  readonly total: number | undefined;
  /** Whether the person narrowed the list (search, filters). */
  readonly isFiltered: boolean;
}

/**
 * A short, unfiltered list shows as a plain table: no toolbar, no pager.
 * A filtered one keeps its toolbar so the filter can be cleared.
 */
export function isCompactTable({ total, isFiltered }: CompactTableInput) {
  return total !== undefined && total < COMPACT_TABLE_ROWS && !isFiltered;
}
