import { describe, expect, it } from "vitest";

import { getFiltersFromColumnFilters } from "./common";

const filterableColumns = [
  { id: "subscriptions", header: "" },
  { id: "orders", header: "" },
];

describe("getFiltersFromColumnFilters", () => {
  it("names only the filters in use", () => {
    expect(
      getFiltersFromColumnFilters({
        columnFilters: [
          { id: "orders", value: ["1"] },
          { id: "unknown", value: ["2"] },
        ],
        filterableColumns,
      }),
    ).toEqual({ orders: ["1"] });
  });

  // Only the last of several quick changes reaches the address.
  it("clears every column without a filter in an update", () => {
    expect(
      getFiltersFromColumnFilters({
        columnFilters: [],
        filterableColumns,
        isUpdate: true,
      }),
    ).toEqual({ subscriptions: null, orders: null });
  });
});
