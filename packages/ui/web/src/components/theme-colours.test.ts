import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** #875: components take colour from theme tokens, never literals. */
const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(path.join(dir, file), "utf8");

describe("theme colours", () => {
  it("never wraps oklch tokens in hsl()", () => {
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".tsx"))) {
      expect(read(file)).not.toContain("hsl(var(--");
    }
  });

  it.each(["dialog.tsx", "drawer.tsx", "sheet.tsx"])(
    "%s scrim uses the shared token",
    (file) => {
      expect(read(file)).toContain("bg-(--scrim)");
      expect(read(file)).not.toContain("bg-black/");
    },
  );

  it("badge has a warning variant on the warning token", () => {
    expect(read("badge.tsx")).toMatch(/warning:\s*"text-warning/);
  });
});
