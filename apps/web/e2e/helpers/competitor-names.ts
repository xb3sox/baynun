import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const reviewPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../docs/marketing/competitor-naming-review.md",
);

/** Competitor names from the naming review's checked list (#849). */
export const COMPETITOR_NAMES: readonly string[] = (() => {
  const doc = readFileSync(reviewPath, "utf8");
  const block =
    /<!-- competitor-names:start -->([\s\S]*?)<!-- competitor-names:end -->/.exec(
      doc,
    );
  if (!block?.[1]) throw new Error(`No competitor-names list in ${reviewPath}`);
  return block[1]
    .split("\n")
    .map((line) => /^- (.+)$/.exec(line.trim())?.[1]?.trim())
    .filter((name): name is string => !!name);
})();

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole-word, case-insensitive match for every listed name. */
const pattern = new RegExp(
  `(?<![\\p{L}\\p{N}])(${COMPETITOR_NAMES.map(escape).join("|")})(?![\\p{L}\\p{N}])`,
  "iu",
);

/** The first competitor name in `text`, or null. */
export const findCompetitorName = (text: string): string | null =>
  pattern.exec(text)?.[1] ?? null;
