import { describe, expect, it, vi } from "vitest";

import { metricDelta } from "./overview-parts";

import type { T } from "./overview-parts";

vi.mock("~/lib/api/server", () => ({ api: {} }));
vi.mock("~/lib/i18n", () => ({ getTranslation: vi.fn<() => void>() }));

const t = ((key: string) => key) as unknown as T;

describe("metricDelta", () => {
  it("compares with the earlier period, an empty one included", () => {
    expect(metricDelta(t, 12, 10, 90, "en")?.label).toBe(
      "home.delta.change.90",
    );
    expect(metricDelta(t, 12, 0, 90, "en")?.label).toBe("home.delta.new.90");
  });

  it("shows nothing when the earlier period is no longer kept (#1177)", () => {
    expect(metricDelta(t, 12, undefined, 90, "en")).toBeNull();
  });
});
