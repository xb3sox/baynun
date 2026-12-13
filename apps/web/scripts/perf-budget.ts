// Fails when the production client JS grows past apps/web/perf-budgets.json.
// Reads the `next build` output (.next), so run it after a build:
//   pnpm --filter web build && pnpm --filter web perf:budget
//
// What is measured (gzip, the way browsers download it):
// - shared root JS: build-manifest `rootMainFiles`, the framework runtime every
//   route loads.
// - root layout JS: the client chunks of the root layout segment, also on
//   every route, beyond the shared root.
// - each budgeted route: the client chunks its segments (layouts, error and
//   not-found boundaries, page) add beyond the two above. The app-level
//   global-error / global-not-found entries are only fetched when those render,
//   so they are not counted. This is a per-route increment budget.
// - each route's first load (shared root + root layout + route): enforced as
//   its own line when the route sets `maxFirstLoadGzipKb`, else only printed.
// - each budgeted file (the embeddable widget): the file itself.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import * as z from "zod";

const KB = 1024;

const budgetSchema = z.object({ maxGzipKb: z.number().positive() });

const perfBudgetsSchema = z.object({
  sharedRootJs: budgetSchema,
  rootLayoutJs: budgetSchema.extend({ segment: z.string().min(1) }),
  routes: z.array(
    budgetSchema.extend({
      name: z.string().min(1),
      route: z.string().min(1),
      maxFirstLoadGzipKb: z.number().positive().optional(),
    }),
  ),
  files: z.array(
    budgetSchema.extend({ name: z.string().min(1), path: z.string().min(1) }),
  ),
});

export type PerfBudgets = z.infer<typeof perfBudgetsSchema>;

export interface BudgetResult {
  name: string;
  files: string[];
  gzipBytes: number;
  maxGzipBytes: number;
  isWithinBudget: boolean;
  /** Routes without a first-load budget: shared root + root layout + route JS, reported only. */
  firstLoadGzipBytes?: number;
}

export const checkBudgets = ({
  appDir,
  budgets,
}: {
  appDir: string;
  budgets: PerfBudgets;
}): BudgetResult[] => {
  const nextDir = join(appDir, ".next");
  const gzipSize = memoize(
    (file: string) => gzipSync(readFileSync(join(nextDir, file))).byteLength,
  );
  const measure = (name: string, files: string[], maxGzipKb: number) => {
    const gzipBytes = sumGzip(files);
    const maxGzipBytes = maxGzipKb * KB;
    return {
      name,
      files,
      gzipBytes,
      maxGzipBytes,
      isWithinBudget: gzipBytes <= maxGzipBytes,
    };
  };

  const sharedRoot = readRootMainFiles(nextDir);
  const routes = budgets.routes.map((route) => ({
    ...route,
    segments: readEntryJsFiles(nextDir, route.route),
  }));
  // Every route manifest carries the root layout; read it from the first.
  const rootLayout = unique(
    Object.entries(routes[0]?.segments ?? {})
      .filter(([segment]) => segment.endsWith(budgets.rootLayoutJs.segment))
      .flatMap(([, files]) => files),
  ).filter((file) => !sharedRoot.includes(file));
  const shared = new Set([...sharedRoot, ...rootLayout]);
  const sumGzip = (files: string[]) =>
    files.reduce((total, file) => total + gzipSize(file), 0);

  return [
    measure("shared root JS", sharedRoot, budgets.sharedRootJs.maxGzipKb),
    measure("root layout JS", rootLayout, budgets.rootLayoutJs.maxGzipKb),
    ...routes.flatMap(({ name, segments, maxGzipKb, maxFirstLoadGzipKb }) => {
      const routeFiles = unique(
        Object.entries(segments)
          .filter(([segment]) => !isAppLevelFallback(segment))
          .flatMap(([, files]) => files),
      ).filter((file) => !shared.has(file));
      const firstLoadFiles = [...shared, ...routeFiles];
      const route = measure(name, routeFiles, maxGzipKb);
      if (maxFirstLoadGzipKb === undefined) {
        return [{ ...route, firstLoadGzipBytes: sumGzip(firstLoadFiles) }];
      }
      return [
        route,
        measure(`${name} first load`, firstLoadFiles, maxFirstLoadGzipKb),
      ];
    }),
    ...budgets.files.map(({ name, path, maxGzipKb }) =>
      measure(name, [join("..", path)], maxGzipKb),
    ),
  ];
};

export const formatReport = (results: BudgetResult[]): string =>
  results
    .map(
      ({
        name,
        files,
        gzipBytes,
        maxGzipBytes,
        isWithinBudget,
        firstLoadGzipBytes,
      }) => {
        const status = isWithinBudget ? "ok  " : "OVER";
        const size = `${toKb(gzipBytes)} / ${toKb(maxGzipBytes)} KB gzip`;
        const firstLoad =
          firstLoadGzipBytes === undefined
            ? ""
            : `  first load ${toKb(firstLoadGzipBytes)} KB gzip (not enforced)`;
        return `${status} ${name.padEnd(34)} ${size.padStart(24)}  (${files.length} files)${firstLoad}`;
      },
    )
    .join("\n");

export const readBudgets = (appDir: string): PerfBudgets =>
  perfBudgetsSchema.parse(
    JSON.parse(readFileSync(join(appDir, "perf-budgets.json"), "utf8")),
  );

const readRootMainFiles = (nextDir: string): string[] => {
  const manifest = z
    .object({ rootMainFiles: z.array(z.string()) })
    .parse(
      JSON.parse(readFileSync(join(nextDir, "build-manifest.json"), "utf8")),
    );
  return manifest.rootMainFiles;
};

const readEntryJsFiles = (
  nextDir: string,
  route: string,
): Record<string, string[]> => {
  const file = join(
    nextDir,
    "server",
    "app",
    `${route}_client-reference-manifest.js`,
  );
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch {
    throw new Error(
      `No client manifest for budgeted route ${route} (${file}). Was it renamed? Update perf-budgets.json.`,
    );
  }
  // The manifest is a script that assigns into globalThis.__RSC_MANIFEST.
  const context: Record<string, unknown> = {};
  runInNewContext(source, context);
  const manifests = z
    .record(
      z.string(),
      z.object({ entryJSFiles: z.record(z.string(), z.array(z.string())) }),
    )
    .parse(context.__RSC_MANIFEST);
  const manifest = manifests[route];
  if (!manifest) throw new Error(`Manifest ${file} has no entry for ${route}`);
  return manifest.entryJSFiles;
};

const isAppLevelFallback = (segment: string) =>
  /\/src\/app\/global-(error|not-found)$/.test(segment) ||
  segment.includes("/next/dist/client/components/builtin/");

const unique = (files: string[]) => [...new Set(files)];

const toKb = (bytes: number) => (bytes / KB).toFixed(1);

const memoize = <T>(fn: (key: string) => T) => {
  const cache = new Map<string, T>();
  return (key: string): T => {
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const value = fn(key);
    cache.set(key, value);
    return value;
  };
};

const main = () => {
  const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const results = checkBudgets({ appDir, budgets: readBudgets(appDir) });
  console.log(formatReport(results));
  const over = results.filter((result) => !result.isWithinBudget);
  if (over.length > 0) {
    console.error(
      `\nPerformance budget exceeded: ${over.map((result) => result.name).join(", ")}. ` +
        "Trim the bundle (dynamic import, server components) rather than raising the budget.",
    );
    process.exit(1);
  }
};

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
