import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as z from "zod";

import { percentile } from "../chat/reply-budget";

/**
 * Per-reply measurement for the live evals (issue #617): time to first
 * token from the turn's start, total reply latency and cost (rewrite,
 * answer, escalated cascade attempts) of every reply a suite plays.
 * Each eval CLI appends its replies as JSON lines to EVAL_REPLY_METRICS_OUT;
 * `eval:replies` reports them against the reply budget.
 */

export const REPLY_BUDGET = {
  /**
   * p95 time to first token the visitor sees, from the turn's start:
   * 1.5 s, a margin for run-to-run variance over the measured all-replies
   * p95 (1,233 ms, run 50636171998); owner decision 2026-12-20, #617.
   */
  ttftP95Ms: 1500,
  /** p95 cost of one reply: rewrite, answer and escalated attempts. */
  costP95Usd: 0.015,
} as const;

export const replyMetricSchema = z.object({
  suite: z.string().min(1),
  model: z.string().min(1),
  ttftMs: z.number().nonnegative(),
  latencyMs: z.number().nonnegative(),
  costUsd: z.number().nonnegative(),
});

export type ReplyMetric = z.infer<typeof replyMetricSchema>;

/**
 * Appends a suite's replies to `path` as JSON lines; a no-op when unset
 * (local runs without EVAL_REPLY_METRICS_OUT).
 */
export function replyMetricsSink(
  suite: string,
  path: string | undefined = process.env.EVAL_REPLY_METRICS_OUT?.trim(),
): (metric: Omit<ReplyMetric, "suite">) => void {
  if (!path) return () => undefined;
  const target = resolveReplyMetricsPath(path);
  mkdirSync(dirname(target), { recursive: true });
  return (metric) => {
    appendFileSync(target, `${JSON.stringify({ suite, ...metric })}\n`, "utf8");
  };
}

/**
 * The sink plus the suite's own replies in memory, so the suite's report
 * prints its cost and latency per reply too (issue #872).
 */
export function recordReplies(
  suite: string,
  path?: string,
): {
  onReply: (metric: Omit<ReplyMetric, "suite">) => void;
  metrics: ReplyMetric[];
} {
  const sink = replyMetricsSink(
    suite,
    path ?? process.env.EVAL_REPLY_METRICS_OUT?.trim(),
  );
  const metrics: ReplyMetric[] = [];
  return {
    metrics,
    onReply: (metric) => {
      metrics.push({ suite, ...metric });
      sink(metric);
    },
  };
}

/** A relative path is from the repo root, whatever the CLI's cwd. */
export function resolveReplyMetricsPath(path: string): string {
  return resolve(import.meta.dirname, "../../../../..", path);
}

/** Parses the JSON lines file; malformed lines throw. */
export function parseReplyMetrics(jsonl: string): ReplyMetric[] {
  return jsonl
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => replyMetricSchema.parse(JSON.parse(line)));
}

export interface ReplySummary {
  replies: number;
  ttftP50Ms: number;
  ttftP95Ms: number;
  latencyMeanMs: number;
  latencyP95Ms: number;
  costMeanUsd: number;
  costP95Usd: number;
  ttftPass: boolean;
  costPass: boolean;
}

export function summarizeReplies(
  metrics: readonly ReplyMetric[],
): ReplySummary {
  const ttft = metrics.map((m) => m.ttftMs);
  const cost = metrics.map((m) => m.costUsd);
  const latency = metrics.map((m) => m.latencyMs);
  const costMeanUsd = mean(cost);
  const ttftP95Ms = percentile(ttft, 95);
  const costP95Usd = percentile(cost, 95);
  return {
    replies: metrics.length,
    ttftP50Ms: percentile(ttft, 50),
    ttftP95Ms,
    latencyMeanMs: mean(latency),
    latencyP95Ms: percentile(latency, 95),
    costMeanUsd,
    costP95Usd,
    ttftPass: ttftP95Ms <= REPLY_BUDGET.ttftP95Ms,
    costPass: costP95Usd <= REPLY_BUDGET.costP95Usd,
  };
}

/**
 * The live-eval gate (#617): all replies, pooled, within the budget. No
 * reply recorded (a run without live suites) passes: nothing was measured.
 */
export function meetsReplyBudget(metrics: readonly ReplyMetric[]): boolean {
  if (metrics.length === 0) return true;
  const overall = summarizeReplies(metrics);
  return overall.ttftPass && overall.costPass;
}

export function formatReplyMetricsReport(
  metrics: readonly ReplyMetric[],
): string {
  const lines = [
    "## ⏱️ Per-reply latency and cost (#617)",
    "",
    `Budget (docs/QUALITY_GATES.md 3.3.1): TTFT p95 ≤ ${REPLY_BUDGET.ttftP95Ms} ms and cost p95 ≤ $${REPLY_BUDGET.costP95Usd} per reply, both from the turn's start (query rewrite and retrieval included). A miss over all replies fails the job.`,
    "",
  ];
  if (metrics.length === 0) {
    lines.push("_No finished replies were recorded._", "");
    return lines.join("\n");
  }
  const suites = [...new Set(metrics.map((m) => m.suite))];
  const rows: Array<[string, ReplySummary]> = [
    ...suites.map((suite): [string, ReplySummary] => [
      suite,
      summarizeReplies(metrics.filter((m) => m.suite === suite)),
    ]),
    ["**All replies**", summarizeReplies(metrics)],
  ];
  lines.push(
    "| Suite | Replies | TTFT p50 (ms) | TTFT p95 (ms) | Latency mean (ms) | Latency p95 (ms) | Cost mean | Cost p95 | TTFT budget | Cost budget |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      ([name, s]) =>
        `| ${name} | ${s.replies} | ${Math.round(s.ttftP50Ms)} | ${Math.round(s.ttftP95Ms)} | ${Math.round(s.latencyMeanMs)} | ${Math.round(s.latencyP95Ms)} | ${usd(s.costMeanUsd)} | ${usd(s.costP95Usd)} | ${verdict(s.ttftPass)} | ${verdict(s.costPass)} |`,
    ),
    "",
    "_All replies pools every suite, both cascade arms included: read each suite's row for its own configuration._",
    "",
  );
  return lines.join("\n");
}

/**
 * One line for a suite's own report (issue #872): cost per reply in USD and
 * reply latency, mean and p95, from the turn's start. `label` names the arm.
 */
export function formatReplyLine(
  metrics: readonly ReplyMetric[],
  label = "Per reply",
): string {
  if (metrics.length === 0) {
    return `\n_${label}: no finished replies were recorded._\n`;
  }
  const s = summarizeReplies(metrics);
  const models = [...new Set(metrics.map((m) => m.model))].join(", ");
  return `\n_${label} (${s.replies} replies, ${models}): cost mean ${usd(s.costMeanUsd)}, p95 ${usd(s.costP95Usd)} (USD); latency mean ${Math.round(s.latencyMeanMs)} ms, p95 ${Math.round(s.latencyP95Ms)} ms; TTFT p95 ${Math.round(s.ttftP95Ms)} ms._\n`;
}

function mean(values: readonly number[]): number {
  return values.length === 0
    ? 0
    : values.reduce((a, b) => a + b, 0) / values.length;
}

function verdict(pass: boolean): string {
  return pass ? "✅ pass" : "❌ fail";
}

function usd(value: number): string {
  return `$${value.toFixed(5)}`;
}
