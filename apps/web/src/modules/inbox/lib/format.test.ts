import { describe, expect, it } from "vitest";

import {
  formatBadgeCount,
  formatClock,
  formatDateTime,
  formatDayLabel,
  formatRelativeTime,
  textDirection,
} from "./format";

describe("textDirection", () => {
  it("follows the first letter, past digits and signs", () => {
    expect(textDirection("20418 طلبي")).toBe("rtl");
    expect(textDirection("«عود» Oud")).toBe("rtl");
    expect(textDirection("Order عود")).toBe("ltr");
  });

  it("leaves a text without letters to the screen", () => {
    expect(textDirection("+966 50 123 4567")).toBeUndefined();
    expect(textDirection("👍")).toBeUndefined();
    expect(textDirection("")).toBeUndefined();
  });
});

describe("formatBadgeCount", () => {
  it("uses Latin digits in both languages (BRAND §7.2)", () => {
    expect(formatBadgeCount(3, "en")).toBe("3");
    expect(formatBadgeCount(3, "ar")).toBe("3");
  });

  it("caps long queues at 99+", () => {
    expect(formatBadgeCount(99, "en")).toBe("99");
    expect(formatBadgeCount(100, "en")).toBe("99+");
    expect(formatBadgeCount(250, "ar")).toBe("99+");
  });
});

// #853: WebKit's ICU formats a bare "ar" with Arabic-Indic digits while Node
// uses Latin ones, so a server-rendered count or time failed hydration in
// Safari. ar-SA defaults to Arabic-Indic digits in every engine, so it shows
// the formatters pin Latin digits (BRAND §7.2) whatever the engine default.
describe("Latin digits in Arabic (#853)", () => {
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  const arabicIndic = /[٠-٩]/;

  it.each([
    ["badge", () => formatBadgeCount(12, "ar-SA")],
    ["badge cap", () => formatBadgeCount(120, "ar-SA")],
    [
      "relative",
      () => formatRelativeTime(new Date(now - 18 * 60_000), "ar-SA", now),
    ],
    ["clock", () => formatClock(new Date(now), "ar-SA")],
    ["date and time", () => formatDateTime(new Date(now), "ar-SA")],
    [
      "day label",
      () => formatDayLabel(new Date(now - 9 * 86_400_000), "ar-SA", now),
    ],
  ])("%s", (_name, format) => {
    expect(format()).not.toMatch(arabicIndic);
  });

  it("keeps the count", () => {
    expect(formatBadgeCount(12, "ar-SA")).toBe("12");
    expect(formatBadgeCount(120, "ar-SA")).toBe("99+");
  });
});
