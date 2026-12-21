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

  it("the global 404 supplies the skip-link target", () => {
    expect(read("../../app/global-not-found.tsx")).toMatch(
      /<main\b[^>]*id="main"/,
    );
  });
});
