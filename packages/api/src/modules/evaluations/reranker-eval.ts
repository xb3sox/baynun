import type { IReranker } from "../core/contracts";
import type { RerankerMode } from "../retrieval/rerankers";
import type { ArabicBenchmarkReport } from "./golden-arabic";

/**
 * Reranker comparison (#605): the dialect set run with the reranker off and
 * with each candidate. A candidate is turned on only with dialect grounding
 * +5 points or more and at most 300 ms p95 added latency per search.
 */
export const RERANKER_MIN_GAIN = 0.05;
export const RERANKER_MAX_ADDED_P95_MS = 300;

export interface RerankStats {
  latenciesMs: number[];
  errors: number;
  costUsd: number;
}

export interface RerankerSummary {
  mode: RerankerMode;
  cases: number;
  grounding: number;
  groundingArEn: number;
  arEnCases: number;
  retrievalHit: number;
  searches: number;
  p95Ms: number;
  errors: number;
  costUsd: number;
  costPerQueryUsd: number;
}

export function createRerankStats(): RerankStats {
  return { latenciesMs: [], errors: 0, costUsd: 0 };
}

/** Times every rerank call (the real duration, past any timeout). */
export function withRerankStats(
  reranker: IReranker,
  stats: RerankStats,
): IReranker {
  return {
    async rerank(input) {
      const started = performance.now();
      try {
        return await reranker.rerank(input);
      } catch (error) {
        stats.errors += 1;
        throw error;
      } finally {
        stats.latenciesMs.push(Math.round(performance.now() - started));
      }
    },
  };
}

/** Nearest-rank 95th percentile; 0 for no samples. */
export function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;
}

export function summarizeRerankerRun(input: {
  mode: RerankerMode;
  report: ArabicBenchmarkReport;
  stats: RerankStats;
  /** Cases whose expected source is English (Arabic query → English source). */
  arEnCaseIds: ReadonlySet<string>;
}): RerankerSummary {
  const answerable = input.report.cases.filter((c) => c.answerable);
  const arEn = answerable.filter((c) => input.arEnCaseIds.has(c.id));
  const questions = input.report.cases.length;
  return {
    mode: input.mode,
    cases: questions,
    grounding: input.report.overall.grounding,
    groundingArEn: ratio(arEn.filter((c) => c.grounded).length, arEn.length),
    arEnCases: arEn.length,
    retrievalHit: ratio(
      answerable.filter((c) => c.retrievalHit).length,
      answerable.length,
    ),
    searches: input.stats.latenciesMs.length,
    p95Ms: p95(input.stats.latenciesMs),
    errors: input.stats.errors,
    costUsd: input.stats.costUsd,
    costPerQueryUsd: questions === 0 ? 0 : input.stats.costUsd / questions,
  };
}

export function meetsRerankerTarget(
  baseline: RerankerSummary,
  candidate: RerankerSummary,
): boolean {
  return (
    candidate.grounding - baseline.grounding >= RERANKER_MIN_GAIN - 1e-9 &&
    candidate.p95Ms - baseline.p95Ms <= RERANKER_MAX_ADDED_P95_MS
  );
}

export function formatRerankerComparison(
  baseline: RerankerSummary,
  candidates: RerankerSummary[],
): string {
  const verdicts = candidates.map((c) => ({
    c,
    ok: meetsRerankerTarget(baseline, c),
  }));
  const winner = verdicts
    .filter((v) => v.ok)
    .sort((a, b) => b.c.grounding - a.c.grounding)[0];
  return [
    "",
    "### Reranker comparison (#605)",
    "",
    `- **Target:** grounding ${pts(RERANKER_MIN_GAIN)} overall vs off, ≤ ${RERANKER_MAX_ADDED_P95_MS} ms p95 added per search`,
    ...verdicts.map(
      ({ c, ok }) =>
        `- \`${c.mode}\`: ${pts(c.grounding - baseline.grounding)}, +${c.p95Ms - baseline.p95Ms} ms p95: ${ok ? "meets target" : "misses target"}`,
    ),
    winner
      ? `- **Winner: \`${winner.c.mode}\`** (set \`RETRIEVAL_RERANKER=${winner.c.mode}\`)`
      : "- **No reranker meets the target: ship with `RETRIEVAL_RERANKER` off**",
    "",
    "| Reranker | Cases | Grounding | Δ | Ar → En grounding | Retrieval hit | Searches | p95 ms | Errors | Cost USD | USD / query |",
    "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...[baseline, ...candidates].map(
      (s) =>
        `| ${s.mode} | ${s.cases} | ${pct(s.grounding)} | ${pts(s.grounding - baseline.grounding)} | ${pct(s.groundingArEn)} (${s.arEnCases}) | ${pct(s.retrievalHit)} | ${s.searches} | ${s.p95Ms} | ${s.errors} | ${s.costUsd.toFixed(4)} | ${s.costPerQueryUsd.toFixed(6)} |`,
    ),
    "",
  ].join("\n");
}

function ratio(n: number, d: number): number {
  return d === 0 ? 0 : n / d;
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function pts(n: number): string {
  return `${n >= 0 ? "+" : ""}${(n * 100).toFixed(1)} pts`;
}
