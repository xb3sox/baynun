import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The API entry is bundled into the web app's server code (route handlers and
 * server components). There `import.meta.dirname` is undefined and file reads
 * make Turbopack trace the whole project, so no module the entry loads may
 * touch the filesystem at load time. Dev-only code (benchmark fixtures, CLIs)
 * must stay off this import graph.
 */

const SRC_DIR = resolve(import.meta.dirname, "..");
const ENTRY = resolve(SRC_DIR, "index.ts");

const FORBIDDEN: { label: string; pattern: RegExp }[] = [
  { label: "import.meta.dirname", pattern: /import\.meta\.dirname/ },
  { label: "import.meta.filename", pattern: /import\.meta\.filename/ },
  { label: "__dirname", pattern: /\b__dirname\b/ },
  { label: "node:fs", pattern: /from\s+["'](?:node:)?fs(?:\/promises)?["']/ },
];

describe("API runtime import graph", () => {
  it("loads no module that reads the filesystem or its own path", () => {
    const parents = walkImportGraph(ENTRY);
    const offenders = [...parents.keys()].flatMap((file) => {
      const source = readFileSync(file, "utf8");
      return FORBIDDEN.filter(({ pattern }) => pattern.test(source)).map(
        ({ label }) => `${label} in ${traceOf(file, parents)}`,
      );
    });

    expect(offenders).toEqual([]);
  });
});

const VALUE_IMPORT =
  /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+["'](\.{1,2}\/[^"']+)["']/gm;
const SIDE_EFFECT_IMPORT = /^\s*import\s+["'](\.{1,2}\/[^"']+)["']/gm;
const DYNAMIC_IMPORT = /\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

/** Every file the entry loads through relative value imports, with its parent. */
function walkImportGraph(entry: string): Map<string, string | null> {
  const parents = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  for (let file = queue.shift(); file; file = queue.shift()) {
    for (const specifier of relativeValueImports(readFileSync(file, "utf8"))) {
      const target = resolveModule(dirname(file), specifier);
      if (!target || parents.has(target)) continue;
      parents.set(target, file);
      queue.push(target);
    }
  }
  return parents;
}

function relativeValueImports(source: string): string[] {
  return [VALUE_IMPORT, SIDE_EFFECT_IMPORT, DYNAMIC_IMPORT].flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1] ?? ""),
  );
}

function resolveModule(fromDir: string, specifier: string): string | null {
  const base = resolve(fromDir, specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, "index.ts"),
    resolve(base, "index.tsx"),
  ];
  return (
    candidates.find((path) => /\.tsx?$/.test(path) && existsSync(path)) ?? null
  );
}

function traceOf(file: string, parents: Map<string, string | null>): string {
  const chain: string[] = [];
  for (let at: string | null | undefined = file; at; at = parents.get(at)) {
    chain.push(relative(SRC_DIR, at));
  }
  return chain.join(" <- ");
}
