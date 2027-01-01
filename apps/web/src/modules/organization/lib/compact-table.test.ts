import { describe, expect, it } from "vitest";

import { COMPACT_TABLE_ROWS, isCompactTable, isOnePage } from "./compact-table";

describe("isCompactTable", () => {
  it("is compact below 10 rows with no filter", () => {
    expect(isCompactTable({ total: 2, isFiltered: false })).toBe(true);
    expect(
      isCompactTable({ total: COMPACT_TABLE_ROWS - 1, isFiltered: false }),
    ).toBe(true);
  });

  it("keeps the toolbar and pager from 10 rows", () => {
    expect(
      isCompactTable({ total: COMPACT_TABLE_ROWS, isFiltered: false }),
    ).toBe(false);
  });

  it("keeps the toolbar while a filter is set, so it can be cleared", () => {
    expect(isCompactTable({ total: 0, isFiltered: true })).toBe(false);
  });

  it("is not compact before the total is known", () => {
    expect(isCompactTable({ total: undefined, isFiltered: false })).toBe(false);
  });

  it("waits for fresh data: a kept previous (filtered) total is not trusted", () => {
    expect(
      isCompactTable({ total: 1, isFiltered: false, isPlaceholderData: true }),
    ).toBe(false);
  });

  it("keeps the pager on a later page", () => {
    expect(isCompactTable({ total: 3, isFiltered: false, pageIndex: 1 })).toBe(
      false,
    );
  });
});

describe("isOnePage", () => {
  it("needs no pager while every row is on the first page", () => {
    expect(isOnePage({ total: 0, pageIndex: 0 })).toBe(true);
    expect(isOnePage({ total: COMPACT_TABLE_ROWS, pageIndex: 0 })).toBe(true);
  });

  it("keeps the pager for more rows, a later page or an unknown total", () => {
    expect(isOnePage({ total: COMPACT_TABLE_ROWS + 1, pageIndex: 0 })).toBe(
      false,
    );
    expect(isOnePage({ total: 3, pageIndex: 1 })).toBe(false);
    expect(isOnePage({ total: undefined, pageIndex: 0 })).toBe(false);
  });
});
