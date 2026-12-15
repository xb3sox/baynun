/**
 * Latency and cost budget per reply (issue #617). Every reply records each
 * step's time, tokens and cost; the budget is checked on the p95 of a batch
 * of replies, never on one.
 */

/** The steps of a grounded reply, in pipeline order. */
export const REPLY_STEPS = [
  "rewrite",
  "retrieve",
  "rerank",
  "generate",
  "checks",
] as const;

export type ReplyStep = (typeof REPLY_STEPS)[number];

export interface ReplyStepUsage {
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
}

export interface ReplyUsage {
  /** From the turn's start to the first text the visitor can see; null: none. */
  ttftMs: number | null;
  totalMs: number;
  costUsd: number;
  steps: Record<ReplyStep, ReplyStepUsage>;
}

export interface ReplyBudget {
  /** p95 time to the first visible token, from the turn's start. */
  ttftP95Ms: number;
  /** p95 cost of one reply, every model call of the turn included. */
  costUsdP95: number;
}

export interface ReplyMeter {
  /** Adds to a step: a step that runs twice (two rewrites) sums. */
  add(step: ReplyStep, usage: Partial<ReplyStepUsage>): void;
  finish(timing: { ttftMs: number | null; totalMs: number }): ReplyUsage;
}

const emptyStep = (): ReplyStepUsage => ({
  durationMs: 0,
  promptTokens: 0,
  completionTokens: 0,
  costUsd: 0,
});

export function createReplyMeter(): ReplyMeter {
  const steps = Object.fromEntries(
    REPLY_STEPS.map((step) => [step, emptyStep()]),
  ) as Record<ReplyStep, ReplyStepUsage>;
  return {
    add(step, usage) {
      const current = steps[step];
      current.durationMs += Math.max(0, usage.durationMs ?? 0);
      current.promptTokens += Math.max(0, usage.promptTokens ?? 0);
      current.completionTokens += Math.max(0, usage.completionTokens ?? 0);
      current.costUsd += Math.max(0, usage.costUsd ?? 0);
    },
    finish({ ttftMs, totalMs }) {
      const costUsd = REPLY_STEPS.reduce(
        (sum, step) => sum + steps[step].costUsd,
        0,
      );
      return {
        ttftMs,
        totalMs,
        costUsd,
        steps: structuredClone(steps),
      };
    },
  };
}

/** Nearest-rank percentile; 0 for no values. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0;
}

export interface ReplyBudgetResult {
  isWithinBudget: boolean;
  ttftP95Ms: number;
  costUsdP95: number;
  breaches: string[];
}

/**
 * p95 of a batch against a budget. A reply that never showed text counts as
 * over the time budget: a silent reply is the slowest one.
 */
export function checkReplyBudget(
  replies: ReplyUsage[],
  budget: ReplyBudget,
): ReplyBudgetResult {
  const ttftP95Ms = percentile(
    replies.map((reply) => reply.ttftMs ?? Number.POSITIVE_INFINITY),
    95,
  );
  const costUsdP95 = percentile(
    replies.map((reply) => reply.costUsd),
    95,
  );
  const breaches = [
    ...(ttftP95Ms > budget.ttftP95Ms
      ? [`p95 time to first token ${ttftP95Ms} ms > ${budget.ttftP95Ms} ms`]
      : []),
    ...(costUsdP95 > budget.costUsdP95
      ? [`p95 cost per reply $${costUsdP95} > $${budget.costUsdP95}`]
      : []),
  ];
  return {
    isWithinBudget: breaches.length === 0,
    ttftP95Ms,
    costUsdP95,
    breaches,
  };
}

/**
 * Budget of the default pipeline on fake providers (CI, #617). Measured
 * locally over 5 runs of 10 replies: p95 time to first token 304-360 ms,
 * p95 cost $0.000011. Time has ~4x headroom for slower CI runners; cost is
 * deterministic. Real-provider numbers: docs/QUALITY_GATES.md.
 */
export const FAKE_PIPELINE_BUDGET: ReplyBudget = {
  ttftP95Ms: 1500,
  costUsdP95: 0.00002,
};
