import { describe, expect, it } from "vitest";

import {
  RAMADAN_EID_PACK,
  emptyPackValues,
  fillAnswer,
  fillSeasonPack,
  hasSeasonPack,
} from "./season-pack";

const filled = Object.fromEntries(
  RAMADAN_EID_PACK.placeholders.map((p) => [p.key, `value-${p.key}`]),
);

const source = (name: string, type = "qa") => ({ name, type });

describe("Ramadan and Eid pack", () => {
  it.each(["ar", "en"] as const)(
    "covers hours, Eid cutoffs, returns, gift wrapping and delays (%s)",
    (language) => {
      const keys = RAMADAN_EID_PACK.placeholders.map((p) => p.key);
      expect(keys).toEqual([
        "ramadanHours",
        "eidHoliday",
        "eidOrderCutoff",
        "returnPolicy",
        "giftWrap",
        "deliveryDelay",
      ]);
      const text = RAMADAN_EID_PACK.pairs[language]
        .map((pair) => pair.answer)
        .join("\n");
      for (const key of keys) expect(text).toContain(`{${key}}`);
    },
  );

  it("refuses to build until every placeholder is filled", () => {
    const values = { ...emptyPackValues(RAMADAN_EID_PACK), giftWrap: "Free" };
    const result = fillSeasonPack(RAMADAN_EID_PACK, "en", values);
    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== "missing") return;
    expect(result.missing).toContain("ramadanHours");
    expect(result.missing).not.toContain("giftWrap");
  });

  it("treats blank values as missing", () => {
    const result = fillSeasonPack(RAMADAN_EID_PACK, "ar", {
      ...filled,
      eidOrderCutoff: "   ",
    });
    expect(result).toEqual({
      ok: false,
      reason: "missing",
      missing: ["eidOrderCutoff"],
    });
  });

  it.each(["ar", "en"] as const)(
    "fills every answer and names the source after the pack (%s)",
    (language) => {
      const result = fillSeasonPack(RAMADAN_EID_PACK, language, filled);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // The source name is what answers cite.
      expect(result.name).toBe(RAMADAN_EID_PACK.name[language]);
      const pairs = JSON.parse(result.content) as {
        question: string;
        answer: string;
      }[];
      expect(pairs).toHaveLength(RAMADAN_EID_PACK.pairs[language].length);
      for (const pair of pairs) expect(pair.answer).not.toMatch(/\{\w+\}/);
      expect(result.content).toContain("value-ramadanHours");
    },
  );

  it("knows when the pack is already among the agent's sources", () => {
    expect(hasSeasonPack(RAMADAN_EID_PACK, undefined)).toBe(false);
    expect(hasSeasonPack(RAMADAN_EID_PACK, [source("FAQ")])).toBe(false);
    expect(
      hasSeasonPack(RAMADAN_EID_PACK, [
        source(RAMADAN_EID_PACK.name.en, "text"),
      ]),
    ).toBe(false);
    expect(
      hasSeasonPack(RAMADAN_EID_PACK, [source(RAMADAN_EID_PACK.name.ar)]),
    ).toBe(true);
    expect(
      hasSeasonPack(RAMADAN_EID_PACK, [source(RAMADAN_EID_PACK.name.en)]),
    ).toBe(true);
    // Added before the pack was renamed.
    expect(hasSeasonPack(RAMADAN_EID_PACK, [source("باقة رمضان والعيد")])).toBe(
      true,
    );
  });

  it("previews a blank as the name of the missing detail", () => {
    expect(fillAnswer("Hours: {ramadanHours}.", {}, (key) => `[${key}]`)).toBe(
      "Hours: [ramadanHours].",
    );
  });

  it("keeps braces typed by the owner as they are", () => {
    const result = fillSeasonPack(RAMADAN_EID_PACK, "en", {
      ...filled,
      giftWrap: "Free {gift} wrap $&",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.content).toContain("Free {gift} wrap $&");
  });
});
