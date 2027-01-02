// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { ChartGuard } from "./chart-guard";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const Broken = (): React.ReactNode => {
  throw new Error("Failed to load chunk");
};

it("says that the chart did not load and leaves the rest of the page", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <>
        <p>{"numbers"}</p>
        <ChartGuard>
          <Broken />
        </ChartGuard>
      </>,
    ),
  );
  expect(host.textContent).toContain("numbers");
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("analytics.chart.error");
  expect(alert?.querySelector("button")?.textContent).toBe(
    "analytics.error.retry",
  );
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
