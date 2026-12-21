import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * #946: in Tailwind v4 `outline-none` sets `outline-style: none`, and
 * `focus-visible:outline-2` only sets the width, so the focus ring never
 * shows. A class list that pairs them must also set a focus outline style
 * (`focus-visible:outline-solid`).
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOTS = [here, path.resolve(here, "../../../packages/ui/web/src")];

const tsxFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(full);
    return entry.name.endsWith(".tsx") ? [full] : [];
  });

/** Text of every `cn(…)`, `cva(…)`, `clsx(…)` call (parens balanced), plus every plain `className="…"`. */
const classLists = (source: string): string[] => {
  const lists: string[] = [];
  for (const match of source.matchAll(/\b(?:cn|cva|clsx)\(/g)) {
    let depth = 0;
    let end = match.index;
    for (; end < source.length; end++) {
      if (source[end] === "(") depth++;
      else if (source[end] === ")" && --depth === 0) break;
    }
    lists.push(source.slice(match.index, end + 1));
  }
  for (const match of source.matchAll(/className="[^"]*"/g))
    lists.push(match[0]);
  return lists;
};

const isBroken = (list: string) =>
  /(^|[\s"'`])outline-none([\s"'`]|$)/.test(list) &&
  /focus-visible:outline-\d/.test(list) &&
  !/focus-visible:outline-(solid|dashed|double|dotted)/.test(list);

describe("focus ring classes", () => {
  it("every class list pairing outline-none with focus-visible:outline-N sets a style", () => {
    const offenders = ROOTS.flatMap(tsxFiles).flatMap((file) =>
      classLists(readFileSync(file, "utf8"))
        .filter(isBroken)
        .map(
          (list) =>
            `${path.relative(here, file)}: ${list.replace(/\s+/g, " ").slice(0, 160)}`,
        ),
    );
    expect(offenders).toEqual([]);
  });
});
