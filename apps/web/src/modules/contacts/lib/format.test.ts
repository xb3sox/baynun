import { describe, expect, it } from "vitest";

import { formatDay, formatPhone } from "./format";

describe("formatPhone", () => {
  it.each([
    ["+966500000014", "+966 50 000 0014"],
    ["+971501234567", "+971 50 123 4567"],
    ["+97141234567", "+971 4 123 4567"],
    ["+96550001234", "+965 5000 1234"],
    ["+201012345678", "+20 10 1234 5678"],
    ["+962790123456", "+962 7 9012 3456"],
  ])("groups %s", (stored, shown) => {
    expect(formatPhone(stored)).toBe(shown);
  });

  it.each(["0559876543", "+9665", "+4915112345678", "+966 50 000 0014", ""])(
    "leaves %s as it is",
    (phone) => {
      expect(formatPhone(phone)).toBe(phone);
    },
  );
});

describe("formatDay", () => {
  const now = new Date("2026-12-30T09:00:00Z");

  it("leaves out this year and shows any other", () => {
    expect(formatDay("2026-03-05T09:00:00Z", "en", now)).toBe("Mar 5");
    expect(formatDay("2025-03-05T09:00:00Z", "en", now)).toBe("Mar 5, 2025");
  });

  it("keeps Latin digits in Arabic", () => {
    expect(formatDay("2026-12-30T09:00:00Z", "ar", now)).toBe("30 ديسمبر");
  });
});
