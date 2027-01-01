import { useEffect } from "react";

import type { ReactTable, RowData } from "@tanstack/react-table";
import type { DataTableFeatures } from "@workspace/ui-web/data-table/data-table-features";

/**
 * Taking away the only row of the last page leaves that page empty, so the
 * list goes back to the last one that still has rows.
 */
export function useLastPage<TData extends RowData>(
  table: ReactTable<DataTableFeatures, TData>,
  /** Rows on all pages together, once known. */
  total: number | undefined,
) {
  const { pageIndex, pageSize } = table.state.pagination;
  const lastPage = Math.max(Math.ceil((total ?? Infinity) / pageSize) - 1, 0);
  useEffect(() => {
    if (pageIndex > lastPage) table.setPageIndex(lastPage);
  }, [table, pageIndex, lastPage]);
}
