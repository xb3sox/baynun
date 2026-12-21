import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * #946: the 404 body renders inside layouts that already own the page's
 * `<main id="main">`, so it must not add a second main landmark. The global
 * 404 has no such layout and supplies the landmark itself.
 */
const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(path.resolve(dir, file), "utf8");

describe("not-found landmarks", () => {
  it("the shared 404 body adds no main landmark", () => {
    expect(read("not-found.tsx")).not.toMatch(/<main\b/);
  });

  // Boundaries rendered outside a layout that owns `<main>` (the global 404,
  // and the locale-level one `notFound()` in /invoice and /dashboard reaches).
  it.each([
    "../../app/global-not-found.tsx",
    "../../app/[locale]/not-found.tsx",
  ])("%s supplies the main landmark", (file) => {
    expect(read(file)).toMatch(/<main\b[^>]*id="main"/);
  });
});
