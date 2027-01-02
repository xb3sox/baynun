import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DIR = new URL("./translations/ar/", import.meta.url);

/** "لـ" left hanging before a value filled in at run time (#1255). */
const DETACHED_LAM = /ل\u0640+\s*["'«(]*\{\{/;

describe("Arabic translations", () => {
  it("never put a detached lam before a placeholder", () => {
    const offending = readdirSync(DIR)
      .filter((file) => file.endsWith(".json"))
      .flatMap((file) =>
        readFileSync(new URL(file, DIR), "utf8")
          .split("\n")
          .filter((line) => DETACHED_LAM.test(line))
          .map((line) => `${file}: ${line.trim()}`),
      );
    expect(offending).toEqual([]);
  });
});
