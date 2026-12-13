// Bundles the worker into plain JS for the production image (issue #39).
//
// The workspace packages (@workspace/api, db, shared, ...) export raw .ts, so
// they are inlined here; every npm package stays an external import that the
// image's prod-only node_modules (`pnpm deploy --prod`) provides. The runtime
// then needs neither tsx nor any devDependency.
//
// esbuild is the copy tsx already brings (pinned by the workspace override).

import { build } from "esbuild";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Plugin } from "esbuild";

const workerDir = path.dirname(fileURLToPath(import.meta.url));

export async function buildWorker({
  outdir = path.join(workerDir, "dist"),
}: BuildWorkerOptions = {}): Promise<void> {
  mkdirSync(outdir, { recursive: true });
  await build({
    entryPoints: [path.join(workerDir, "src/cli.ts")],
    outfile: path.join(outdir, "cli.js"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    jsx: "automatic",
    sourcemap: true,
    legalComments: "none",
    logLevel: "warning",
    plugins: [externalNpmPackages],
    // Lets bundled CJS-style code call require() in the ESM output.
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  });
  // parser.ts starts `new URL("./pdf-parse-worker.mjs", import.meta.url)` (and
  // the XLSX one) as a worker thread; in the bundle import.meta.url is
  // dist/cli.js.
  for (const file of PARSER_WORKER_FILES) {
    copyFileSync(
      path.join(workerDir, "../../packages/api/src/modules/knowledge", file),
      path.join(outdir, file),
    );
  }
}

/** Worker-thread scripts parser.ts loads next to the bundle. */
const PARSER_WORKER_FILES = [
  "pdf-parse-worker.mjs",
  "xlsx-parse-worker.mjs",
] as const;

// Bare imports other than @workspace/* stay external when Node's ESM loader
// can resolve them as written; the rest (CJS deep imports without an
// extension, such as lodash/capitalize) are bundled.
const externalNpmPackages: Plugin = {
  name: "external-npm-packages",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.path.startsWith("@workspace/")) return undefined;
      if (!isNodeResolvable(args.path)) return undefined;
      return { path: args.path, external: true };
    });
  },
};

// Node's ESM rules, not tsx's (which add extensions): a deep import resolves
// through the package's "exports" map, or else only as an exact file path.
function isNodeResolvable(specifier: string): boolean {
  const parts = specifier.split("/");
  const nameLength = specifier.startsWith("@") ? 2 : 1;
  const subpath = parts.slice(nameLength).join("/");
  if (!subpath) return true;
  const packageDir = findPackageDir(parts.slice(0, nameLength).join("/"));
  if (!packageDir) return true;
  const manifest: unknown = JSON.parse(
    readFileSync(path.join(packageDir, "package.json"), "utf8"),
  );
  if (typeof manifest === "object" && manifest && "exports" in manifest) {
    return true;
  }
  const target = path.join(packageDir, subpath);
  return existsSync(target) && statSync(target).isFile();
}

function findPackageDir(name: string): string | undefined {
  for (let dir = workerDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json"))) return candidate;
    if (path.dirname(dir) === dir) return undefined;
  }
}

interface BuildWorkerOptions {
  outdir?: string;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildWorker();
}
