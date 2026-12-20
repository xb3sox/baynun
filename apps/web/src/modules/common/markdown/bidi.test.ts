import { describe, expect, it } from "vitest";

import { splitBidiIsolates } from "./bidi";

const isolated = (text: string) =>
  splitBidiIsolates(text)
    .filter((segment) => segment.isolate)
    .map((segment) => segment.text);

describe("splitBidiIsolates", () => {
  it("isolates phone numbers, emails, URLs and order IDs in Arabic text", () => {
    expect(
      isolated(
        "مرحبا، اتصل على +966 50 123 4567 أو راسل help@baynun.sa، الرابط https://baynun.sa/track؟ طلبك ORD-1042 و #88",
      ),
    ).toEqual([
      "+966 50 123 4567",
      "help@baynun.sa",
      "https://baynun.sa/track",
      "ORD-1042",
      "#88",
    ]);
  });

  it("isolates Arabic-Indic phone numbers", () => {
    expect(isolated("رقمي ٠٥٠١٢٣٤٥٦٧ شكرا")).toEqual(["٠٥٠١٢٣٤٥٦٧"]);
  });

  it("leaves short numbers and plain words alone", () => {
    expect(isolated("السعر 120 ريال لمدة 3 أيام، iPhone Pro")).toEqual([]);
  });

  it("keeps every character in order", () => {
    const text = "Call +1 (555) 010-9999, then visit www.example.com.";
    expect(
      splitBidiIsolates(text)
        .map((segment) => segment.text)
        .join(""),
    ).toBe(text);
    expect(isolated(text)).toEqual(["+1 (555) 010-9999", "www.example.com"]);
  });

  it("keeps emails such as first.last+tag@mail.example.co.uk whole", () => {
    expect(isolated("راسل first.last+tag@mail.example.co.uk الآن")).toEqual([
      "first.last+tag@mail.example.co.uk",
    ]);
  });

  it.each(["a", "+1", "a-", "a.", "a1"])(
    "scans a 50k run of %j in linear time",
    (unit) => {
      const text = unit.repeat(50_000 / unit.length);
      const start = performance.now();
      splitBidiIsolates(text);
      expect(performance.now() - start).toBeLessThan(50);
    },
  );
});
