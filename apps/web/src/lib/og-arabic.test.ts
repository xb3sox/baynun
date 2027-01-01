import { describe, expect, it } from "vitest";

import { arabicLine } from "./og-arabic";

/** Right to left, as a reader meets it. */
const backwards = (text: string) => Array.from(text).reverse().join("");

/** The line with plain letters in place of the joined shapes. */
const plain = (text: string) => arabicLine(text).normalize("NFKC");

describe("arabicLine", () => {
  it("draws each letter in the shape its neighbours ask for", () => {
    // ba at the start, ya in the middle, ta at the end.
    expect(arabicLine("بيت")).toBe("\uFE96\uFEF4\uFE91");
    // ra joins only the letter before it, so both alefs stand alone.
    expect(arabicLine("دار")).toBe("\uFEAD\uFE8D\uFEA9");
    // Nothing joins a lone hamza.
    expect(arabicLine("شيء")).toBe("\uFE80\uFEF2\uFEB7");
    expect(arabicLine("سلام")).toBe("\uFEE1\uFEFC\uFEB3");
    expect(arabicLine("گهوة")).toBe("\uFE93\uFEEE\uFEEC\uFB94");
    expect(arabicLine("چ")).toBe("چ");
  });

  it("starts at the right, also around a full stop, a comma or a bracket", () => {
    for (const name of ["متجر الريف", "د. سارة الغامدي", "الريف، الرياض"]) {
      expect(plain(name)).toBe(backwards(name));
    }
    expect(plain("الريف (الرياض)")).toBe(
      `(${backwards("الرياض")}) ${backwards("الريف")}`,
    );
    expect(plain("مساعد «نور»")).toBe(
      `«${backwards("نور")}» ${backwards("مساعد")}`,
    );
  });

  it("keeps Latin words and numbers as they are", () => {
    const shop = backwards("متجر");
    expect(plain("متجر Baynun 24")).toBe(`Baynun 24 ${shop}`);
    expect(plain("متجر 24/7")).toBe(`24/7 ${shop}`);
    expect(plain("متجر ٢٤ ساعة")).toBe(`${backwards("ساعة")} ٢٤ ${shop}`);
    expect(plain("متجر (UAE)")).toBe(`(UAE) ${shop}`);
    expect(arabicLine("Al Reef Trading")).toBe("Al Reef Trading");
  });

  it("leaves out vowel marks and hidden signs, as the logo does", () => {
    expect(arabicLine("بَيْنُون")).toBe(arabicLine("بينون"));
    expect(arabicLine("\u2067محـــمد\u2069")).toBe(arabicLine("محمد"));
  });
});
