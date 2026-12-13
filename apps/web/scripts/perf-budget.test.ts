import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkBudgets, formatReport, readBudgets } from "./perf-budget";

import type { PerfBudgets } from "./perf-budget";

const KB = 1024;
const ROOT_LAYOUT = "[project]/apps/web/src/app/[locale]/layout";
const MARKETING_PAGE = "/[locale]/(marketing)/page";

let appDir: string;

const write = (path: string, contents: string | Buffer) => {
  const file = join(appDir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
};

// Random bytes do not compress, so gzip size is roughly the raw size.
const chunk = (name: string, kb: number) => {
  write(`.next/static/chunks/${name}`, randomBytes(Math.round(kb * KB)));
  return `static/chunks/${name}`;
};

const writeRoute = (route: string, entryJSFiles: Record<string, string[]>) => {
  const manifest = { clientModules: {}, entryJSFiles };
  write(
    `.next/server/app${route}_client-reference-manifest.js`,
    `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n` +
      `globalThis.__RSC_MANIFEST[${JSON.stringify(route)}] = ${JSON.stringify(manifest)};\n`,
  );
};

const budgets = (overrides: Partial<PerfBudgets> = {}): PerfBudgets => ({
  sharedRootJs: { maxGzipKb: 50 },
  rootLayoutJs: { segment: "src/app/[locale]/layout", maxGzipKb: 50 },
  routes: [{ name: "marketing home", route: MARKETING_PAGE, maxGzipKb: 30 }],
  files: [{ name: "widget", path: "public/widget.js", maxGzipKb: 5 }],
  ...overrides,
});

const writeBuild = ({ pageKb }: { pageKb: number }) => {
  const runtime = chunk("runtime.js", 20);
  const layout = chunk("layout.js", 10);
  const page = chunk("page.js", pageKb);
  const globalNotFound = chunk("global-not-found.js", 40);
  write(
    ".next/build-manifest.json",
    JSON.stringify({ rootMainFiles: [runtime], polyfillFiles: [] }),
  );
  writeRoute(MARKETING_PAGE, {
    "[project]/apps/web/src/app/global-not-found": [globalNotFound],
    [ROOT_LAYOUT]: [layout],
    "[project]/apps/web/src/app/[locale]/(marketing)/page": [
      runtime,
      layout,
      page,
    ],
  });
  write("public/widget.js", randomBytes(2 * KB));
};

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "perf-budget-"));
});

afterEach(() => {
  rmSync(appDir, { recursive: true, force: true });
});

describe("checkBudgets", () => {
  it("passes when every bundle is within its budget", () => {
    writeBuild({ pageKb: 10 });

    const results = checkBudgets({ appDir, budgets: budgets() });

    expect(results.map((r) => [r.name, r.isWithinBudget])).toEqual([
      ["shared root JS", true],
      ["root layout JS", true],
      ["marketing home", true],
      ["widget", true],
    ]);
  });

  it("counts only what a route adds beyond the shared root and root layout", () => {
    writeBuild({ pageKb: 10 });

    const [, , route] = checkBudgets({ appDir, budgets: budgets() });

    // runtime (20 KB) and layout (10 KB) are shared; global-not-found is not
    // loaded on a normal render. Only page.js counts.
    expect(route?.files).toEqual(["static/chunks/page.js"]);
    expect(route?.gzipBytes).toBeGreaterThan(9 * KB);
    expect(route?.gzipBytes).toBeLessThan(11 * KB);
  });

  it("reports a route's full first load without enforcing it", () => {
    writeBuild({ pageKb: 10 });

    const results = checkBudgets({ appDir, budgets: budgets() });
    const route = results.find((r) => r.name === "marketing home");

    // runtime (20) + layout (10) + page (10); global-not-found excluded.
    expect(route?.firstLoadGzipBytes).toBeGreaterThan(39 * KB);
    expect(route?.firstLoadGzipBytes).toBeLessThan(42 * KB);
    expect(route?.isWithinBudget).toBe(true);
    expect(formatReport(results)).toMatch(/first load .* \(not enforced\)/);
  });

  it("enforces a route's first load when it has a first-load budget", () => {
    writeBuild({ pageKb: 10 });
    const withFirstLoad = (maxFirstLoadGzipKb: number) =>
      budgets({
        routes: [
          {
            name: "marketing home",
            route: MARKETING_PAGE,
            maxGzipKb: 30,
            maxFirstLoadGzipKb,
          },
        ],
      });

    // runtime (20) + layout (10) + page (10) = ~40 KB first load.
    const over = checkBudgets({ appDir, budgets: withFirstLoad(35) });
    const firstLoad = over.find((r) => r.name === "marketing home first load");

    expect(firstLoad?.isWithinBudget).toBe(false);
    expect(firstLoad?.files).toEqual([
      "static/chunks/runtime.js",
      "static/chunks/layout.js",
      "static/chunks/page.js",
    ]);
    expect(over.find((r) => r.name === "marketing home")?.isWithinBudget).toBe(
      true,
    );
    expect(formatReport(over)).not.toMatch(/not enforced/);

    const within = checkBudgets({ appDir, budgets: withFirstLoad(45) });
    expect(
      within.find((r) => r.name === "marketing home first load")
        ?.isWithinBudget,
    ).toBe(true);
  });

  it("fails a route that grows over its budget", () => {
    writeBuild({ pageKb: 40 });

    const route = checkBudgets({ appDir, budgets: budgets() }).find(
      (r) => r.name === "marketing home",
    );

    expect(route?.isWithinBudget).toBe(false);
    expect(formatReport(route ? [route] : [])).toMatch(/OVER/);
  });

  it("fails the shared root when the framework runtime grows", () => {
    writeBuild({ pageKb: 10 });

    const [shared] = checkBudgets({
      appDir,
      budgets: budgets({ sharedRootJs: { maxGzipKb: 10 } }),
    });

    expect(shared?.isWithinBudget).toBe(false);
  });

  it("throws on a budgets file that does not match the schema", () => {
    write("perf-budgets.json", JSON.stringify({ sharedRootJs: {} }));

    expect(() => readBudgets(appDir)).toThrow(/maxGzipKb/);
  });

  it("throws when a budgeted route is missing from the build", () => {
    writeBuild({ pageKb: 10 });

    expect(() =>
      checkBudgets({
        appDir,
        budgets: budgets({
          routes: [
            { name: "gone", route: "/[locale]/gone/page", maxGzipKb: 1 },
          ],
        }),
      }),
    ).toThrow(/gone/);
  });
});

describe("committed perf-budgets.json", () => {
  const webDir = fileURLToPath(new URL("..", import.meta.url));

  it("ratchets the first load of every budgeted marketing route", () => {
    const { routes } = readBudgets(webDir);

    expect(routes.length).toBeGreaterThan(0);
    expect(
      routes
        .filter((route) => route.maxFirstLoadGzipKb === undefined)
        .map((route) => route.name),
    ).toEqual([]);
  });
});
