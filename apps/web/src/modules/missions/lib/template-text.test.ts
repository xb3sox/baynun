import { describe, expect, it } from "vitest";

import { renderTemplatePreview } from "~/modules/inbox/lib/state";

import {
  placeOf,
  templateLine,
  templateParts,
  templateTitle,
} from "./template-text";

const BODY = "Hello {{1}},\nyour plan ends on {{ 2 }}. Call us, {{1}}!";

describe("templateParts", () => {
  it.each([
    [[]],
    [["Noura"]],
    [["Noura", " 15 January "]],
    [["", "15 January"]],
    [["$& {{2}}", "x"]],
  ])("joins to the message that is sent, with %j", (values) => {
    for (const body of [BODY, "{{1}}{{2}}", "No values", "{{9}} {{x}}", ""]) {
      const joined = templateParts(body, values)
        .map(({ text }) => text)
        .join("");
      expect(joined).toBe(renderTemplatePreview(body, values));
    }
  });

  it("knows which places are still empty", () => {
    expect(
      templateParts(BODY, ["Noura"]).filter(({ kind }) => kind === "value"),
    ).toEqual([
      { kind: "value", text: "Noura", number: 1, isFilled: true },
      { kind: "value", text: "{{ 2 }}", number: 2, isFilled: false },
      { kind: "value", text: "Noura", number: 1, isFilled: true },
    ]);
  });
});

describe("placeOf", () => {
  it("names a value by the words before it", () => {
    expect(placeOf(BODY, 1)).toEqual({ side: "after", words: "Hello" });
    expect(placeOf(BODY, 2)).toEqual({ side: "after", words: "plan ends on" });
    expect(placeOf("مرحبًا {{1}}، ينتهي اشتراكك", 1)).toEqual({
      side: "after",
      words: "مرحبًا",
    });
  });

  it("takes the words after it when the message starts with it", () => {
    expect(placeOf("{{1}}, your plan ends today", 1)).toEqual({
      side: "before",
      words: "your plan ends",
    });
  });

  it("says nothing when the words name no place, or two", () => {
    expect(placeOf("{{1}} {{2}}", 1)).toBeNull();
    expect(placeOf("Hello", 1)).toBeNull();
    const twice = "Order {{1}}. Order {{2}}. Total {{3}}";
    expect(placeOf(twice, 1)).toBeNull();
    expect(placeOf(twice, 2)).toBeNull();
    expect(placeOf(twice, 3)).toEqual({ side: "after", words: "Total" });
  });
});

it("reads a template's name as words", () => {
  expect(templateTitle("renewal_offer")).toBe("Renewal offer");
});

it("puts a template on one line", () => {
  expect(templateLine(BODY)).toBe(
    "Hello […], your plan ends on […]. Call us, […]!",
  );
});
