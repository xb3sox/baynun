import { describe, expect, it } from "vitest";

import { scrubPii } from "../adapters/trace-adapter";

describe("phone numbers in traces (#993)", () => {
  it.each([
    "+966 50 123 4567",
    "+966-50-123-4567",
    "+966 (0)50 123 4567",
    "+966501234567",
    "966501234567",
    "00966 50 123 4567",
    "050 123 4567",
    "0501234567",
    "050 12 34 567",
    "+966 11 234 5678",
    "011 234 5678",
    "٠٥٠ ١٢٣ ٤٥٦٧",
    "+٩٦٦ ٥٠ ١٢٣ ٤٥٦٧",
    "+971 50 123 4567",
    "+20 10 1234 5678",
  ])("masks %s", (phone) => {
    expect(scrubPii(`رقمي ${phone}, call me`)).toBe(
      "رقمي [REDACTED_PHONE], call me",
    );
  });

  it.each([
    "order 1700000000000",
    "order 512345678",
    "due 05-12-2026 14:30",
    "at 2026-01-12 11:30:45",
    "price 1,250,000.00",
    "10+12345678",
  ])("leaves %s alone", (text) => {
    expect(scrubPii(text)).toBe(text);
  });
});
