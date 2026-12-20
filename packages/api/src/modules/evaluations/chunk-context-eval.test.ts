import { describe, expect, it } from "vitest";

import {
  chunkEmbeddingText,
  isChunkContextEnabled,
} from "../knowledge/chunker";
import {
  compareChunkContext,
  formatChunkContextComparison,
} from "./chunk-context-eval";

import type { ArabicBenchmarkReport, ArabicSliceScore } from "./golden-arabic";

function slice(name: string, grounding: number): ArabicSliceScore {
  return {
    slice: name,
    cases: 10,
    answerable: 10,
    grounding,
    refusal: 1,
    languageMatch: 1,
  };
}

function report(
  overall: number,
  dialects: Record<string, number>,
): ArabicBenchmarkReport {
  return {
    system: "baynun",
    datasetVersion: "ar-dialects-v1",
    generationMode: "fake",
    timestamp: "2026-12-20T00:00:00.000Z",
    overall: slice("overall", overall),
    byDialect: Object.entries(dialects).map(([k, v]) => slice(k, v)),
    byDomain: [],
    cases: [],
  };
}

describe("chunkEmbeddingText (#623)", () => {
  const chunk = { title: "clinic-faq.md", heading: "أوقات العمل" };

  it("is the bare content when the flag is off", () => {
    expect(chunkEmbeddingText("نفتح 9 صباحاً", chunk, false)).toBe(
      "نفتح 9 صباحاً",
    );
  });

  it("prefixes title (no extension) and heading when on", () => {
    expect(chunkEmbeddingText("نفتح 9 صباحاً", chunk, true)).toBe(
      "clinic-faq\nأوقات العمل\n\nنفتح 9 صباحاً",
    );
  });

  it("does not repeat a heading the content starts with", () => {
    expect(chunkEmbeddingText("أوقات العمل: نفتح 9 صباحاً", chunk, true)).toBe(
      "clinic-faq\n\nأوقات العمل: نفتح 9 صباحاً",
    );
  });

  it("leaves content alone with no title or heading", () => {
    expect(chunkEmbeddingText("x", {}, true)).toBe("x");
  });

  it("is off unless KNOWLEDGE_CHUNK_CONTEXT=true", () => {
    expect(isChunkContextEnabled({})).toBe(false);
    expect(isChunkContextEnabled({ KNOWLEDGE_CHUNK_CONTEXT: "false" })).toBe(
      false,
    );
    expect(isChunkContextEnabled({ KNOWLEDGE_CHUNK_CONTEXT: " TRUE " })).toBe(
      true,
    );
  });
});

describe("compareChunkContext (#623)", () => {
  it("keeps it when grounding rises 3 points and no slice drops over 2", () => {
    const result = compareChunkContext(
      report(0.75, { najdi: 0.7, msa: 0.8 }),
      report(0.78, { najdi: 0.75, msa: 0.785 }),
    );
    expect(result.meetsTarget).toBe(true);
    expect(result.worstSlice?.slice).toBe("msa");
    expect(formatChunkContextComparison(result)).toContain("met: keep on");
  });

  it("keeps it off when the overall gain is under 3 points", () => {
    const result = compareChunkContext(
      report(0.75, { najdi: 0.7 }),
      report(0.77, { najdi: 0.72 }),
    );
    expect(result.meetsTarget).toBe(false);
  });

  it("keeps it off when one slice drops more than 2 points", () => {
    const result = compareChunkContext(
      report(0.75, { najdi: 0.7, msa: 0.8 }),
      report(0.8, { najdi: 0.9, msa: 0.77 }),
    );
    expect(result.meetsTarget).toBe(false);
    expect(formatChunkContextComparison(result)).toContain("not met: keep off");
  });

  it("ignores slices with no answerable cases", () => {
    const off = report(0.75, { najdi: 0.7 });
    off.byDialect.push({ ...slice("gulf", 0), answerable: 0 });
    const result = compareChunkContext(off, report(0.8, { najdi: 0.75 }));
    expect(result.slices.map((s) => s.slice)).toEqual(["najdi"]);
    expect(result.meetsTarget).toBe(true);
  });
});
