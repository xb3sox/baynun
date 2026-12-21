import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * #946: the toast viewport is a landmark region a screen reader lists; Base UI
 * names it "Notifications" in English, so the layout names it in the page's
 * language.
 */
const source = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "layout.tsx"),
  "utf8",
);

describe("locale layout", () => {
  it("names the toast region from translations", () => {
    expect(source).toMatch(
      /<Toaster[\s\S]*?"aria-label":\s*t\("common:notifications"\)/,
    );
  });
});
