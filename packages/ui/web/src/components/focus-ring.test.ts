import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * DESIGN.md "Focus" (#271): form controls show a solid 2 px outline in
 * `--ring` with a 2 px offset, never a translucent ring.
 */
const SOLID_OUTLINE = [
  "focus-visible:outline-ring",
  "focus-visible:outline-2",
  "focus-visible:outline-offset-2",
  "focus-visible:outline-solid",
];

const CONTROLS = [
  "input.tsx",
  "textarea.tsx",
  "checkbox.tsx",
  "radio-group.tsx",
];

const dir = path.dirname(fileURLToPath(import.meta.url));

describe("form control focus", () => {
  it.each(CONTROLS)("%s uses the solid focus outline", (file) => {
    const source = readFileSync(path.join(dir, file), "utf8");

    for (const token of SOLID_OUTLINE) expect(source).toContain(token);
    expect(source).not.toContain("focus-visible:ring-ring/50");
    expect(source).not.toMatch(/focus-visible:ring-(\d|\[)/);
  });
});

/** Every component: focus states never use a translucent ring (#271 sweep). */
const COMPONENTS = readdirSync(dir).filter(
  (file) => file.endsWith(".tsx") && !file.includes(".test."),
);

describe("component focus", () => {
  it.each(COMPONENTS)("%s has no translucent focus ring", (file) => {
    const source = readFileSync(path.join(dir, file), "utf8");

    expect(source).not.toMatch(
      /(focus-visible|has-focus|focused=true\]\/day|active=true\]):ring-[a-z-]+\/\d+/,
    );
  });
});
