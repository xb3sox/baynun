import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * `env.config` holds the server env schema and runs the production startup
 * guard (with its sample-secret list). Anything a `"use client"` module imports
 * ships to the browser, so client code reads env only through `env.client`.
 * Walks the app's own import graph from every client entry (issue #747).
 */
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(appDir, "src");
const SERVER_ENV = join(appDir, "env.config.ts");
const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

describe("client env boundary", () => {
  it("finds client entries to check", () => {
    expect(clientEntries().length).toBeGreaterThan(20);
  });

  it("keeps env.config out of every client module graph", () => {
    const leaks = clientEntries().flatMap((entry) => {
      const path = findPath(entry, SERVER_ENV);
      return path
        ? [path.map((file) => relative(appDir, file)).join(" -> ")]
        : [];
    });
    expect(leaks).toEqual([]);
  });

  it("keeps env.client free of server env", () => {
    expect(findPath(join(appDir, "env.client.ts"), SERVER_ENV)).toBeUndefined();
  });
});

const listFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) return listFiles(file);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [file] : [];
  });

const directive = (source: string) =>
  /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use (client|server)["']/.exec(
    source,
  )?.[1];

/** Browser entries: `"use client"` modules plus Next's client instrumentation. */
const clientEntries = () => [
  join(appDir, "instrumentation-client.ts"),
  ...listFiles(srcDir).filter(
    (file) => directive(readFileSync(file, "utf8")) === "client",
  ),
];

/** Any clause before `from` (multiline, comments, `$` names); stops at `;` or a quote. */
const IMPORT =
  /(?:import|export)\s+(?:type\s+)?(?:[^;'"]+?\s*from\s*)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

const resolveImport = (from: string, specifier: string) => {
  const base = specifier.startsWith("~/")
    ? join(srcDir, specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : undefined;
  if (!base) return undefined;
  // `./x.js` may name `./x.ts` (TypeScript ESM style).
  return [base, base.replace(/\.js$/, "")]
    .flatMap((candidate) => EXTENSIONS.map((ext) => candidate + ext))
    .find((file) => /\.tsx?$/.test(file) && isFile(file));
};

const isFile = (file: string) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** Runtime imports only: `import type` is erased and never bundled. */
const importsOf = (file: string) => {
  const source = readFileSync(file, "utf8");
  return [...source.matchAll(IMPORT)]
    .filter(([statement]) => !/^(?:import|export)\s+type\s/.test(statement))
    .map(([, from, dynamic]) => resolveImport(file, from ?? dynamic ?? ""))
    .filter((target): target is string => !!target);
};

/** Breadth-first path from `entry` to `target`; server actions are not bundled. */
const findPath = (entry: string, target: string) => {
  const parents = new Map<string, string | undefined>([[entry, undefined]]);
  const queue = [entry];
  for (let file = queue.shift(); file; file = queue.shift()) {
    if (file === target) {
      const path = [file];
      for (let parent = parents.get(file); parent; parent = parents.get(parent))
        path.unshift(parent);
      return path;
    }
    if (file !== entry && directive(readFileSync(file, "utf8")) === "server")
      continue;
    for (const next of importsOf(file)) {
      if (parents.has(next)) continue;
      parents.set(next, file);
      queue.push(next);
    }
  }
  return undefined;
};
