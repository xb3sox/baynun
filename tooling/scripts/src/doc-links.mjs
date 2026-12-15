// Doc link check (issue #843): fails when a tracked Markdown file has a relative
// link or image whose target file does not exist. External links, pure anchors and
// the out-of-scope trees (.agents/, packages/cms/) are skipped.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const SKIP = [/^\.agents\//, /^packages\/cms\//, /(^|\/)node_modules\//];
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;
const INLINE = /!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)/g;
const REFERENCE = /^\s{0,3}\[(?!\^)[^\]]+\]:\s*<?(\S+?)>?(?:\s+.*)?$/gm;

/** Strip fenced code blocks and inline code spans so their examples are not checked. */
const stripCode = (text) =>
  text
    .replace(/^(\s*)(```|~~~)[\s\S]*?^\1\2[^\n]*$/gm, "")
    .replace(/`[^`\n]*`/g, "");

/** Relative link targets in one Markdown text, without anchors or queries. */
export const findLinks = (text) => {
  const body = stripCode(text);
  const targets = [
    ...[...body.matchAll(INLINE)].map((match) => match[1]),
    ...[...body.matchAll(REFERENCE)].map((match) => match[1]),
  ];
  return targets
    .filter((target) => target && !EXTERNAL.test(target))
    .map((target) => decodeURIComponent(target.replace(/[?#].*$/, "")))
    .filter(Boolean);
};

/** Broken links as `file: target` strings for the given repo-relative files. */
export const check = (files, root = ROOT) =>
  files.flatMap((file) =>
    findLinks(readFileSync(join(root, file), "utf8"))
      .filter((target) => {
        const base = target.startsWith("/") ? root : join(root, dirname(file));
        return !existsSync(resolve(base, target.replace(/^\//, "")));
      })
      .map((target) => `${file}: ${target}`),
  );

const trackedMarkdown = () =>
  execFileSync("git", ["ls-files", "*.md"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => file && !SKIP.some((skip) => skip.test(file)));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const broken = check(trackedMarkdown());
  if (broken.length > 0) {
    console.error(`Broken relative links in Markdown (${broken.length}):`);
    for (const line of broken) console.error(`  ${line}`);
    process.exit(1);
  }
  console.log("doc-links: all relative Markdown links resolve");
}
