// Fails when AGENTS.md names a repo path that does not exist, so the file
// agents read first cannot drift from the tree. Usage:
//   node tooling/scripts/src/agents-md.mjs
// Checked: backticked tokens that start with a top-level directory or are a
// root-level .md file. Globs, placeholders, commands and node_modules are skipped.
import { existsSync, readFileSync } from "node:fs";

const ROOTS =
  /^(apps|packages|tooling|docs|marketing|media|\.github|\.agents)\//;
const ROOT_DOC = /^[A-Z_]+\.md$/;
const SKIP = /[*<>{}$\s…]|node_modules/;

const tokens = new Set(
  [...readFileSync("AGENTS.md", "utf8").matchAll(/`([^`\n]+)`/g)].map(
    (m) => m[1],
  ),
);
const missing = [...tokens]
  .filter((t) => !SKIP.test(t) && (ROOTS.test(t) || ROOT_DOC.test(t)))
  .filter((t) => !existsSync(t));

if (missing.length > 0) {
  console.error(
    `agents-md: AGENTS.md names ${missing.length} missing path(s):`,
  );
  for (const t of missing) console.error(`  ${t}`);
  process.exit(1);
}
console.log("agents-md: every named path exists");
