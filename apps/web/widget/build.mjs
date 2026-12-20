// Builds apps/web/public/widget.js from widget/src and enforces the size
// budget. CI rebuilds and runs `git diff --exit-code` on the output, so the
// committed file cannot drift from the source.
import { build, transform } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const BUDGET_GZIP_BYTES = 20 * 1024;
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const outFile = at("../public/widget.js");

const css = await transform(readFileSync(at("src/styles.css"), "utf8"), {
  loader: "css",
  minify: true,
  target: ["chrome105", "firefox110", "safari16"],
});

const result = await build({
  entryPoints: [at("src/index.ts")],
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2020"],
  legalComments: "none",
  write: false,
  define: { __WIDGET_CSS__: JSON.stringify(css.code.trim()) },
  banner: {
    js: "/* Baynun chat widget. Generated from apps/web/widget/src by `pnpm widget:build`; do not edit. */",
  },
});

const code = result.outputFiles[0].contents;
writeFileSync(outFile, code);

const gzipBytes = gzipSync(code).byteLength;
console.log(
  `widget.js: ${code.byteLength} bytes, ${gzipBytes} bytes gzip (budget ${BUDGET_GZIP_BYTES})`,
);
if (gzipBytes > BUDGET_GZIP_BYTES) {
  console.error(
    `widget.js is ${gzipBytes} bytes gzip, over the ${BUDGET_GZIP_BYTES}-byte budget`,
  );
  process.exit(1);
}
