import { describe, expect, it, vi } from "vitest";

import { activityPath, canReadActivity } from "./access";

vi.mock("../../../../../env.client", () => ({ default: {} }));

describe("canReadActivity", () => {
  it("lets owners and admins in, and nobody else", () => {
    expect(canReadActivity("owner")).toBe(true);
    expect(canReadActivity("admin")).toBe(true);
    expect(canReadActivity("member")).toBe(false);
    expect(canReadActivity("something-else")).toBe(false);
    expect(canReadActivity(null)).toBe(false);
    expect(canReadActivity(undefined)).toBe(false);
  });
});

describe("activityPath", () => {
  it("sits under Data & privacy", () => {
    expect(activityPath("acme")).toBe(
      "/dashboard/acme/settings/privacy/activity",
    );
  });
});
