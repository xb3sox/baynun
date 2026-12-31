import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// The web app loads the templates in server components, where React has no
// context and no state: one `createContext` here breaks every page.
it("the templates use no React context or hooks", () => {
  const files = readdirSync(import.meta.dirname, { recursive: true })
    .map(String)
    .filter((file) => /\.tsx?$/.test(file) && !file.includes(".test."));
  const found = files.filter((file) =>
    /\bcreateContext\b|\buse(?:[A-Z]\w*)?\(/.test(
      readFileSync(join(import.meta.dirname, file), "utf8"),
    ),
  );

  expect(files.length).toBeGreaterThan(30);
  expect(found).toEqual([]);
});
