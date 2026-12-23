import { describe, expect, it } from "vitest";

import { scrubPii } from "../adapters/trace-adapter";

const CARD = "4111 1111 1111 1111";

describe("cards and emails in traces (#999)", () => {
  it.each([
    `+965 5123 4567 ${CARD}`,
    `050 123 4567 ${CARD}`,
    `050 123 4567 ${CARD} 123`,
    `+1 212 555 4567 ${CARD}`,
    `5123-4567-4111-1111-1111-1111`,
    `${CARD} 2026`,
    `${CARD} ${CARD}`,
    `0551 234 567 ${CARD} ${CARD}`,
    `${CARD} 0551 234 567`,
    `${CARD} 057 910 6476 ${CARD}`,
    `${CARD} 055.123.4567`,
    `${CARD} +966 50 123 4567`,
    `${CARD} 055 123 4567`,
    "3782 822463 10005",
    "3782-822463-10005",
    "4111.1111.1111.1111",
    "4111  1111  1111  1111",
    "4111 - 1111 - 1111 - 1111",
    "4111\u00A01111\u00A01111\u00A01111",
    "4111\u202F1111\u202F1111\u202F1111",
    "\u200E4111\u200E 1111 1111 1111\u200E",
    "٤١١١ ١١١١ ١١١١ ١١١١",
    "٤١١١١١١١١١١١١١١١",
    "۴۱۱۱-۱۱۱۱-۱۱۱۱-۱۱۱۱",
    "٣٧٨٢ ٨٢٢٤٦٣ ١٠٠٠٥",
    "بطاقتي ٤١١١ 1111 ١١١١ 1111 شكرا",
    "4111\u20101111\u20101111\u20101111",
    "\u20684111\u2069 1111 1111 1111",
    "٢4111111111111111",
    // No listed prefix: test numbers with a valid check digit.
    "9682000000000006",
    "٩٦٨٢٠٠٠٠٠٠٠٠٠٠٠٦",
    "3530111333300000",
    "6200000000000000000",
  ])("leaves no digit of %s", (text) => {
    expect(scrubPii(text)).not.toMatch(/\p{Nd}/u);
  });

  it.each([
    "room 4111, 2 guests",
    "2024 2025 2026",
    "378 822 10",
    "٢٠٢٤ ٢٠٢٥ ٢٠٢٦",
    "order 9682000000000005",
  ])("leaves %s alone", (text) => {
    expect(scrubPii(text)).toBe(text);
  });

  it.each([
    ["a@b.com_x@y.com", "[REDACTED_EMAIL][REDACTED_EMAIL]"],
    [`${"a".repeat(200)}@b.com`, "[REDACTED_EMAIL]"],
    ["(sara.k+shop@example.co.uk)", "([REDACTED_EMAIL])"],
  ])("masks the emails in %s", (text, masked) => {
    expect(scrubPii(text)).toBe(masked);
  });

  it.each(["a", "a.", "+", "1", "1111 ", "1 ", "a@", "a@b."])(
    "stays fast on 80,000 characters of %j",
    (unit) => {
      const text = unit.repeat(80_000 / unit.length);
      const started = performance.now();
      scrubPii(text);
      expect(performance.now() - started).toBeLessThan(1000);
    },
  );
});
