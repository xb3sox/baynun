import { describe, expect, it } from "vitest";

import {
  canManageInbox,
  isLabelColor,
  LABEL_COLORS,
  LABEL_SWATCHES,
  labelDotClass,
  labelSwatch,
} from "./labels";

describe("label colours", () => {
  it("maps every API token to its own static class", () => {
    const classes = LABEL_COLORS.map(labelDotClass);
    expect(new Set(classes).size).toBe(LABEL_COLORS.length);
    expect(classes.every((c) => /^bg-[a-z0-9-]+$/.test(c))).toBe(true);
    expect(labelDotClass("chart-3")).toBe("bg-chart-3");
  });

  it("offers each colour once and still knows every stored one", () => {
    expect(LABEL_SWATCHES.map(labelSwatch)).toEqual([...LABEL_SWATCHES]);
    expect(new Set(LABEL_COLORS.map(labelSwatch))).toEqual(
      new Set(LABEL_SWATCHES),
    );
  });

  it("falls back to primary for an unknown value", () => {
    expect(isLabelColor("hotpink")).toBe(false);
    expect(isLabelColor("toString")).toBe(false);
    expect(labelDotClass("hotpink")).toBe("bg-primary");
  });
});

describe("canManageInbox", () => {
  it("allows admins and owners only, as the API does", () => {
    expect(canManageInbox("owner")).toBe(true);
    expect(canManageInbox("admin")).toBe(true);
    expect(canManageInbox("member")).toBe(false);
    expect(canManageInbox(undefined)).toBe(false);
  });
});
