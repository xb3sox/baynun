import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * #623 guard (two Codex findings on #925): every knowledge path that embeds
 * chunks must build the text with `chunkEmbeddingText`, or a source marked
 * `chunkContext` ends up with vectors that disagree with its mark.
 */
const DIR = import.meta.dirname;
/** Provider implementations, not callers. */
const PROVIDERS = new Set(["embeddings.ts"]);

describe("chunk embedding paths (#623)", () => {
  const callers = readdirSync(DIR).filter(
    (file) =>
      file.endsWith(".ts") &&
      !file.endsWith(".test.ts") &&
      !PROVIDERS.has(file) &&
      readFileSync(resolve(DIR, file), "utf8").includes(".generateEmbeddings("),
  );

  it("finds the known re-embed paths", () => {
    expect(callers).toEqual(
      expect.arrayContaining([
        "indexer.ts",
        "embedding-migration.ts",
        "dimension-migration.ts",
      ]),
    );
  });

  it.each(callers)("%s embeds through chunkEmbeddingText", (file) => {
    expect(readFileSync(resolve(DIR, file), "utf8")).toContain(
      "chunkEmbeddingText(",
    );
  });
});
