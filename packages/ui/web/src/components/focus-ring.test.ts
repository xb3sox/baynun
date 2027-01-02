import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * DESIGN.md "Focus" (#271): form controls show a solid 2 px outline in
 * `--ring`, never a translucent ring. Round a small box it stands 2 px off; on
 * a field it lies on the field's own border, so the two read as one frame.
 */
const OUTLINE = ["outline-ring", "outline-2", "outline-solid"];

const BOXES = ["checkbox.tsx", "radio-group.tsx"];
const FIELDS = [
  "input.tsx",
  "textarea.tsx",
  "select.tsx",
  "input-group.tsx",
  "input-otp.tsx",
  "chips-input.tsx",
];

const dir = path.dirname(fileURLToPath(import.meta.url));

describe("form control focus", () => {
  it.each([
    ...BOXES.map((file) => [file, ":outline-offset-2"] as const),
    ...FIELDS.map((file) => [file, ":-outline-offset-1"] as const),
  ])("%s uses the solid focus outline, %s", (file, offset) => {
    const source = readFileSync(path.join(dir, file), "utf8");
    for (const token of OUTLINE) expect(source).toContain(`:${token}`);
    expect(source).toContain(offset);
    expect(source).not.toContain("focus-visible:ring-ring/50");
    // `ring-0` takes one away.
    expect(source).not.toMatch(/focus-visible:ring-([1-9]|\[)/);
  });

  it.each(FIELDS)("%s never draws a second frame off its border", (file) => {
    const source = readFileSync(path.join(dir, file), "utf8");

    expect(source).not.toMatch(/:outline-offset-2/);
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
