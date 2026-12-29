import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * #853: every Intl number, date or relative-time formatter that takes the UI
 * language pins Latin digits (BRAND §7.2). Left to the engine, a bare "ar"
 * gives Latin digits in Node and Arabic-Indic ones in WebKit, so the server
 * render and Safari's hydration disagree (React error #418). The chat widget
 * follows the same rule.
 */
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ROOTS = ["src", "widget/src"].map((dir) => path.join(WEB, dir));
const CALL = /new Intl\.(?:NumberFormat|DateTimeFormat|RelativeTimeFormat)\(/g;
/** Fixed Latin locales need no pin. */
const FIXED_LATIN = /^\s*"en(?:-US|-GB)?"\s*[,)]/;

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return sources(file);
    return /\.tsx?$/.test(name) && !name.includes(".test.") ? [file] : [];
  });

/** The text between a call's parentheses. */
const callArgs = (text: string, open: number): string => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
};

describe("Intl formatters pin Latin digits (#853)", () => {
  it("every formatter with a variable locale sets numberingSystem", () => {
    const missing = ROOTS.flatMap(sources).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return [...text.matchAll(CALL)]
        .map((match) => callArgs(text, match.index + match[0].length - 1))
        .filter(
          (args) =>
            !FIXED_LATIN.test(args) &&
            !/numberingSystem|\bLATN\b|-u-nu-latn|numberLocale|dateLocale|gregorianLocale/.test(
              args,
            ),
        )
        .map((args) => `${path.relative(WEB, file)}: ${args.slice(0, 60)}`);
    });
    expect(missing).toEqual([]);
  });
});
