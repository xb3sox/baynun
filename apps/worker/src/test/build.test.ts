import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { buildWorker } from "../../build";

const workerDir = path.join(import.meta.dirname, "../..");

const outdir = mkdtempSync(path.join(tmpdir(), "baynun-worker-build-"));

afterAll(() => {
  rmSync(outdir, { recursive: true, force: true });
});

describe("worker build", () => {
  it("bundles the workspace sources into plain JS that needs no tsx", async () => {
    await buildWorker({ outdir });

    const bundle = readFileSync(path.join(outdir, "cli.js"), "utf8");
    // Workspace packages export raw .ts: they must be inlined, not imported.
    expect(bundle).not.toMatch(/from\s*["']@workspace\//);
    expect(bundle).not.toMatch(/import\(["']@workspace\//);
    expect(bundle).not.toMatch(/["']tsx["']/);
    // The production-config guard still runs first: the first module the
    // entry initialises at top level is the startup guard, before any env
    // preset validates.
    const topLevelInits = bundle.match(/^init_\w+\(\);$/gm) ?? [];
    expect(topLevelInits[0]).toBe("init_startup_guard();");
    // The PDF and XLSX parsers load their worker thread files next to the
    // bundle.
    expect(existsSync(path.join(outdir, "pdf-parse-worker.mjs"))).toBe(true);
    expect(existsSync(path.join(outdir, "xlsx-parse-worker.mjs"))).toBe(true);
  }, 120_000);

  it("declares every package the bundle imports as a production dependency", async () => {
    await buildWorker({ outdir });
    const bundle = readFileSync(path.join(outdir, "cli.js"), "utf8");
    const manifest = JSON.parse(
      readFileSync(path.join(workerDir, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    const dependencies = Object.keys(manifest.dependencies ?? {});

    const specifiers = [
      ...bundle.matchAll(
        // An import/export statement's `from` (never crossing a quote, so a
        // SQL string's "from 'true'" is not one) or a dynamic import().
        /(?:\b(?:import|export)\s[^;'"`]*?\bfrom\s*|\bimport\(\s*)["'](@?[a-z0-9][\w.-]*(?:\/[\w.-]+)*)["']/g,
      ),
    ].map((match) => match[1] ?? "");
    const packages = new Set(
      specifiers
        .filter((specifier) => !specifier.startsWith("node:"))
        .filter((specifier) => !builtinModules.includes(specifier))
        .map((specifier) =>
          specifier
            .split("/")
            .slice(0, specifier.startsWith("@") ? 2 : 1)
            .join("/"),
        ),
    );
    // The PDF parser's worker thread imports unpdf on its own.
    packages.add("unpdf");

    expect(packages.size).toBeGreaterThan(0);
    expect(
      [...packages].filter((name) => !dependencies.includes(name)),
    ).toEqual([]);
    // Workspace packages are inlined at build time, so the image's
    // `pnpm deploy --prod` must not pull their whole dependency trees (and
    // the dev toolchain that comes with their peers) in.
    expect(
      dependencies.filter((name) => name.startsWith("@workspace/")),
    ).toEqual([]);
  }, 120_000);
});
