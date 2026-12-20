import type { ArabicBenchmarkReport, ArabicSliceScore } from "./golden-arabic";

/**
 * Chunk-context experiment (#623): the dialect set run twice, chunks embedded
 * without and with their title + heading. Kept only if overall grounding
 * rises by at least 3 points and no slice drops by more than 2.
 */
export const CHUNK_CONTEXT_MIN_GAIN = 0.03;
export const CHUNK_CONTEXT_MAX_SLICE_DROP = 0.02;

export interface ChunkContextSliceDelta {
  slice: string;
  off: number;
  on: number;
  delta: number;
}

export interface ChunkContextComparison {
  overall: ChunkContextSliceDelta;
  slices: ChunkContextSliceDelta[];
  worstSlice: ChunkContextSliceDelta | null;
  meetsTarget: boolean;
}

export function compareChunkContext(
  off: ArabicBenchmarkReport,
  on: ArabicBenchmarkReport,
): ChunkContextComparison {
  const overall = sliceDelta("overall", off.overall, on.overall);
  const onSlices = new Map(
    [...on.byDialect, ...on.byDomain].map((s) => [s.slice, s]),
  );
  const slices = [...off.byDialect, ...off.byDomain]
    .filter((s) => s.answerable > 0)
    .flatMap((s) => {
      const match = onSlices.get(s.slice);
      return match && match.answerable > 0
        ? [sliceDelta(s.slice, s, match)]
        : [];
    });
  const worstSlice = slices.reduce<ChunkContextSliceDelta | null>(
    (worst, s) => (worst === null || s.delta < worst.delta ? s : worst),
    null,
  );
  const meetsTarget =
    overall.delta >= CHUNK_CONTEXT_MIN_GAIN - 1e-9 &&
    (worstSlice === null ||
      worstSlice.delta >= -CHUNK_CONTEXT_MAX_SLICE_DROP - 1e-9);
  return { overall, slices, worstSlice, meetsTarget };
}

export function formatChunkContextComparison(
  comparison: ChunkContextComparison,
): string {
  return [
    "",
    "### Chunk-context experiment (#623)",
    "",
    `- **Target:** grounding ${pts(CHUNK_CONTEXT_MIN_GAIN)} overall, no slice below ${pts(-CHUNK_CONTEXT_MAX_SLICE_DROP)}`,
    `- **Verdict:** ${comparison.meetsTarget ? "met: keep on" : "not met: keep off"}`,
    "",
    "| Slice | Grounding off | Grounding on | Δ |",
    "| :--- | ---: | ---: | ---: |",
    ...comparison.slices.map(row),
    row(comparison.overall),
    "",
  ].join("\n");
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function pts(n: number): string {
  return `${n >= 0 ? "+" : ""}${(n * 100).toFixed(1)} pts`;
}

function row(s: ChunkContextSliceDelta): string {
  return `| ${s.slice} | ${pct(s.off)} | ${pct(s.on)} | ${pts(s.delta)} |`;
}

function sliceDelta(
  slice: string,
  off: ArabicSliceScore,
  on: ArabicSliceScore,
): ChunkContextSliceDelta {
  return {
    slice,
    off: off.grounding,
    on: on.grounding,
    delta: on.grounding - off.grounding,
  };
}
