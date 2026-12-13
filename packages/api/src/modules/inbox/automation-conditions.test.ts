import { describe, expect, it } from "vitest";

import {
  foldText,
  matchesCondition,
  matchesConditions,
  neededFacts,
} from "./automation-conditions";

import type { AutomationFacts } from "./automation-conditions";

const facts: AutomationFacts = {
  channel: "whatsapp",
  priority: "high",
  labelIds: ["vip", "billing"],
  text: "مرحبا، أريد إسترجاع الطلب رقم ١٢٣ please",
  withinBusinessHours: false,
};

describe("inbox automation conditions (issue #479)", () => {
  it("channel: matches when the conversation's channel is listed", () => {
    expect(
      matchesCondition({ type: "channel", channels: ["whatsapp"] }, facts),
    ).toBe(true);
    expect(
      matchesCondition(
        { type: "channel", channels: ["widget", "email"] },
        facts,
      ),
    ).toBe(false);
  });

  it("label: matches when the conversation has any listed label", () => {
    expect(
      matchesCondition({ type: "label", labelIds: ["other", "vip"] }, facts),
    ).toBe(true);
    expect(
      matchesCondition({ type: "label", labelIds: ["other"] }, facts),
    ).toBe(false);
    expect(
      matchesCondition(
        { type: "label", labelIds: ["vip"] },
        { ...facts, labelIds: [] },
      ),
    ).toBe(false);
  });

  it("priority: matches when the conversation's priority is listed", () => {
    expect(
      matchesCondition(
        { type: "priority", priorities: ["urgent", "high"] },
        facts,
      ),
    ).toBe(true);
    expect(
      matchesCondition({ type: "priority", priorities: ["low"] }, facts),
    ).toBe(false);
  });

  it("text contains: any value, folding case, Arabic letter variants and digits", () => {
    // Unmarked alef (استرجاع) finds the hamza spelling (إسترجاع).
    expect(
      matchesCondition(
        { type: "text_contains", values: ["refund", "استرجاع"] },
        facts,
      ),
    ).toBe(true);
    expect(
      matchesCondition({ type: "text_contains", values: ["PLEASE"] }, facts),
    ).toBe(true);
    // Arabic-Indic digits match Latin ones.
    expect(
      matchesCondition({ type: "text_contains", values: ["123"] }, facts),
    ).toBe(true);
    expect(
      matchesCondition({ type: "text_contains", values: ["cancel"] }, facts),
    ).toBe(false);
    // No visitor text yet: never matches.
    expect(
      matchesCondition(
        { type: "text_contains", values: ["refund"] },
        { ...facts, text: null },
      ),
    ).toBe(false);
  });

  it("business hours: inside or outside the agent's hours", () => {
    expect(
      matchesCondition({ type: "business_hours", within: false }, facts),
    ).toBe(true);
    expect(
      matchesCondition({ type: "business_hours", within: true }, facts),
    ).toBe(false);
    expect(
      matchesCondition(
        { type: "business_hours", within: true },
        { ...facts, withinBusinessHours: true },
      ),
    ).toBe(true);
  });

  it("all conditions must hold; none always matches", () => {
    expect(matchesConditions([], facts)).toBe(true);
    expect(
      matchesConditions(
        [
          { type: "channel", channels: ["whatsapp"] },
          { type: "priority", priorities: ["high"] },
        ],
        facts,
      ),
    ).toBe(true);
    expect(
      matchesConditions(
        [
          { type: "channel", channels: ["whatsapp"] },
          { type: "priority", priorities: ["low"] },
        ],
        facts,
      ),
    ).toBe(false);
  });

  it("folds diacritics, tatweel and teh marbuta", () => {
    expect(foldText("  مَـرْحَبَةً  ")).toBe(foldText("مرحبه"));
    expect(foldText("Hello   World")).toBe("hello world");
  });

  it("loads only the facts the conditions need", () => {
    expect(neededFacts([])).toEqual({
      labels: false,
      text: false,
      businessHours: false,
    });
    expect(
      neededFacts([
        { type: "label", labelIds: ["a"] },
        { type: "business_hours", within: true },
      ]),
    ).toEqual({ labels: true, text: false, businessHours: true });
  });
});
