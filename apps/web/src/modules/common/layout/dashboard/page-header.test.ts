import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const DASHBOARD = join(SRC, "app/[locale]/dashboard");

/**
 * Routes that keep their own header on purpose (docs/DESIGN.md, App system):
 * the inbox is a two-pane app whose `h1` sits in the list pane.
 */
const EXCEPTIONS = new Set([
  "[organization]/inbox/page.tsx",
  "[organization]/inbox/[conversationId]/page.tsx",
]);

const HEADER = /<(PageHeader|SettingsHeading)\b/;

const listPages = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listPages(path);
    return entry.name === "page.tsx" ? [path] : [];
  });

const resolveModule = (specifier: string): string | undefined => {
  const base = join(SRC, specifier.replace(/^~\//, ""));
  return [
    `${base}.tsx`,
    `${base}.ts`,
    join(base, "index.tsx"),
    join(base, "index.ts"),
  ].find(existsSync);
};

/** The page itself or a `~/modules` file it imports renders the header. */
const usesPageHeader = (page: string): boolean => {
  const source = readFileSync(page, "utf8");
  if (HEADER.test(source)) return true;
  const imports = [...source.matchAll(/from "(~\/modules\/[^"]+)"/g)];
  return imports.some(([, specifier]) => {
    const file = specifier ? resolveModule(specifier) : undefined;
    return file ? HEADER.test(readFileSync(file, "utf8")) : false;
  });
};

/** A page that only redirects renders no component. */
const isRedirectOnly = (page: string): boolean => {
  const source = readFileSync(page, "utf8");
  return /\bredirect\(/.test(source) && !/<[A-Z]/.test(source);
};

describe("PageHeader coverage (#287)", () => {
  const pages = listPages(DASHBOARD).map((page) => ({
    page,
    route: relative(DASHBOARD, page).replaceAll("\\", "/"),
  }));

  it("finds the dashboard routes", () => {
    expect(pages.length).toBeGreaterThan(20);
  });

  it("uses PageHeader on every dashboard route", () => {
    const missing = pages
      .filter(({ route }) => !EXCEPTIONS.has(route))
      .filter(({ page }) => !isRedirectOnly(page) && !usesPageHeader(page))
      .map(({ route }) => route);
    expect(missing).toEqual([]);
  });

  it("keeps every exception a real route", () => {
    const routes = new Set(pages.map(({ route }) => route));
    expect([...EXCEPTIONS].filter((route) => !routes.has(route))).toEqual([]);
  });
});
