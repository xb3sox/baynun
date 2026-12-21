import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * #946: in Tailwind v4 `outline-none` sets `outline-style: none`, and
 * `focus-visible:outline-2` only sets the width, so the focus ring never
 * shows. A class string that pairs them must also set
 * `focus-visible:outline-solid`.
 */
const root = path.dirname(fileURLToPath(import.meta.url));

const tsxFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(full);
    return entry.name.endsWith(".tsx") ? [full] : [];
  });

const CLASS_STRING = /"[^"\n]*"/g;

describe("focus ring classes", () => {
  it("every outline-none + focus-visible:outline-N string sets a solid style", () => {
    const offenders = tsxFiles(root).flatMap((file) =>
      (readFileSync(file, "utf8").match(CLASS_STRING) ?? [])
        .filter(
          (value) =>
            /(^|[\s"])outline-none([\s"]|$)/.test(value) &&
            /focus-visible:outline-\d/.test(value) &&
            !/focus-visible:outline-(solid|dashed|double|dotted)/.test(value),
        )
        .map((value) => `${path.relative(root, file)}: ${value}`),
    );
    expect(offenders).toEqual([]);
  });
});
