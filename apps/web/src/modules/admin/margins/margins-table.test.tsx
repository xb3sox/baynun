// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MarginsTable } from "./margins-table";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

const row = (name: string, aiCostUsd: number, isPaying = false) => ({
  id: name,
  name,
  aiCostUsd,
  whatsappFeesUsd: isPaying ? 3 : 0,
  grossMarginUsd: (isPaying ? 100 : 0) - aiCostUsd,
  amounts: {
    revenueUsd: `revenue-${name}`,
    aiCostUsd: `cost-${name}`,
    whatsappFeesUsd: `fees-${name}`,
    grossMarginUsd: `gross-${name}`,
  },
  messages: isPaying ? "38 templates" : null,
  margin: isPaying ? "42%" : "No revenue",
  hasRevenue: isPaying,
  isBelow: isPaying,
});

// As the server sends them: no revenue first, then the lowest margin.
const ROWS = [row("a", 2), row("b", 2), row("c", 9), row("d", 5, true)];

const host = document.createElement("div");
let root = createRoot(host);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<MarginsTable caption="Margins" rows={ROWS} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const order = () =>
  [...host.querySelectorAll("tbody tr a")].map((link) => link.textContent);
const sortBy = (column: string) =>
  act(() =>
    [...host.querySelectorAll<HTMLButtonElement>("th button")]
      .find((button) => button.textContent === `margins.columns.${column}`)
      ?.click(),
  );
const sortedHeads = () =>
  [...host.querySelectorAll("th[aria-sort]")].map(
    (head) => `${head.textContent} ${head.getAttribute("aria-sort")}`,
  );

describe("MarginsTable", () => {
  it("keeps the server's order and says which column it is", () => {
    expect(order()).toEqual(["a", "b", "c", "d"]);
    expect(sortedHeads()).toEqual(["margins.columns.marginPercent ascending"]);
  });

  it("starts with the highest cost, then turns round, ties in place", () => {
    sortBy("aiCostUsd");
    expect(order()).toEqual(["c", "d", "a", "b"]);
    expect(sortedHeads()).toEqual(["margins.columns.aiCostUsd descending"]);
    sortBy("aiCostUsd");
    expect(order()).toEqual(["a", "b", "d", "c"]);
  });

  it("starts with the worst gross margin", () => {
    sortBy("grossMarginUsd");
    expect(order()).toEqual(["c", "a", "b", "d"]);
  });

  it("shows fees and the margin in a phone row only where there are some", () => {
    const phoneRows = [...host.querySelectorAll("li")];
    expect(phoneRows[0]?.textContent).not.toContain("fees-a");
    expect(phoneRows[0]?.textContent).not.toContain("No revenue");
    expect(phoneRows[3]?.textContent).toContain("fees-d (38 templates)");
    expect(phoneRows[3]?.textContent).toContain("42%");
    expect(phoneRows[3]?.textContent).toContain("margins.belowThreshold");
  });
});
