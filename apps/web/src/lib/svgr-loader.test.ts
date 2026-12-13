import svgrLoader from "@svgr/webpack";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// next.config.ts runs every `*.svg` import through @svgr/webpack (svgo 3,
// css-select, css-what). Guards the css-what override (issue #731): SVGs must
// still compile, including a <style> block that svgo parses with css-what.

const SVG_ROOT = fileURLToPath(
  new URL("../../../../packages/ui/shared/src/assets/svg", import.meta.url),
);

const STYLED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.a, rect[fill="red"] > g:not(.b) { fill: blue }</style><rect class="a" fill="red" width="10" height="10"/></svg>`;

describe("@svgr/webpack (the SVG import loader)", () => {
  it("compiles every SVG the UI package imports", async () => {
    const files = listSvgs(SVG_ROOT);
    expect(files.length).toBeGreaterThan(0);

    const failed: string[] = [];
    for (const file of files) {
      const code = await runLoader(readFileSync(file, "utf8"), file);
      if (!code.includes("export default")) failed.push(file);
    }
    expect(failed).toEqual([]);
  });

  it("inlines a <style> selector, which svgo parses with css-what", async () => {
    const code = await runLoader(STYLED_SVG, path.join(SVG_ROOT, "styled.svg"));

    expect(code).toContain("export default");
    expect(code).not.toContain("<style");
    expect(code).toMatch(/fill: "(?:blue|#00f)"/);
  });
});

function listSvgs(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".svg"))
    .map((name) => path.join(dir, name));
}

function runLoader(source: string, resourcePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const context: LoaderContextStub = {
      resourcePath,
      getOptions: () => ({}),
      async: () => (error, result) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(String(result));
      },
    };
    Reflect.apply(svgrLoader, context, [source]);
  });
}

interface LoaderContextStub {
  resourcePath: string;
  getOptions: () => Record<string, never>;
  async: () => (error: Error | null | undefined, result?: string) => void;
}
