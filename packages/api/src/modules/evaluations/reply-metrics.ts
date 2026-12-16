import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as z from "zod";

import type { IModelGateway } from "../core/contracts";

/**
 * Per-reply measurement for the live evals (issue #617): time to first
 * token, total reply latency and cost of every reply a suite generates.
 * Each eval CLI appends its replies as JSON lines to EVAL_REPLY_METRICS_OUT;
 * `eval:replies` reports them against the reply budget.
 */

export const REPLY_BUDGET = {
  /** p95 time to first token the visitor sees. */
  ttftP95Ms: 800,
  /** Mean cost of one reply, escalated cascade attempts included. */
  costPerReplyUsd: 0.015,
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
 * Records each finished reply of `gateway`: the visitor's TTFT, the whole
 * reply's latency, and its cost (the answering model's usage plus any
 * escalated cascade attempt's). Unfinished replies (cap, abort) are not
 * counted.
 */
export function withReplyMetrics(
  gateway: IModelGateway,
  record: (metric: Omit<ReplyMetric, "suite">) => void,
): IModelGateway {
  return {
    calculateCost: (model, prompt, completion) =>
      gateway.calculateCost(model, prompt, completion),
    ...(gateway.generateText && {
      generateText: gateway.generateText.bind(gateway),
    }),
    streamText(call) {
      let escalationCostUsd = 0;
      return gateway.streamText({
        ...call,
        onCascadeEscalation: async (attempt) => {
          escalationCostUsd += gateway.calculateCost(
            attempt.model,
            attempt.promptTokens,
            attempt.completionTokens,
          );
          await call.onCascadeEscalation?.(attempt);
        },
        onFinish: async (finish) => {
          record({
            model: finish.model,
            ttftMs: finish.ttftMs,
            latencyMs: finish.durationMs,
            costUsd:
              gateway.calculateCost(
                finish.model,
                finish.promptTokens,
                finish.completionTokens,
              ) + escalationCostUsd,
          });
          await call.onFinish?.(finish);
        },
      });
    },
  };
}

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

/** Nearest-rank percentile (p in 0-100); 0 for no values. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(rank, 1)) - 1] ?? 0;
}

export interface ReplySummary {
  replies: number;
  ttftP50Ms: number;
  ttftP95Ms: number;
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
  const costMeanUsd =
    cost.length === 0 ? 0 : cost.reduce((a, b) => a + b, 0) / cost.length;
  const ttftP95Ms = percentile(ttft, 95);
  return {
    replies: metrics.length,
    ttftP50Ms: percentile(ttft, 50),
    ttftP95Ms,
    latencyP95Ms: percentile(
      metrics.map((m) => m.latencyMs),
      95,
    ),
    costMeanUsd,
    costP95Usd: percentile(cost, 95),
    ttftPass: ttftP95Ms < REPLY_BUDGET.ttftP95Ms,
    costPass: costMeanUsd < REPLY_BUDGET.costPerReplyUsd,
  };
}

export function formatReplyMetricsReport(
  metrics: readonly ReplyMetric[],
): string {
  const lines = [
    "## ⏱️ Per-reply latency and cost (#617)",
    "",
    `Budget: TTFT p95 < ${REPLY_BUDGET.ttftP95Ms} ms, mean cost < $${REPLY_BUDGET.costPerReplyUsd} per reply.`,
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
    "| Suite | Replies | TTFT p50 (ms) | TTFT p95 (ms) | Latency p95 (ms) | Cost mean | Cost p95 | TTFT budget | Cost budget |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      ([name, s]) =>
        `| ${name} | ${s.replies} | ${Math.round(s.ttftP50Ms)} | ${Math.round(s.ttftP95Ms)} | ${Math.round(s.latencyP95Ms)} | ${usd(s.costMeanUsd)} | ${usd(s.costP95Usd)} | ${verdict(s.ttftPass)} | ${verdict(s.costPass)} |`,
    ),
    "",
    "_All replies pools every suite, both cascade arms included: read each suite's row for its own configuration._",
    "",
  );
  return lines.join("\n");
}

function verdict(pass: boolean): string {
  return pass ? "✅ pass" : "❌ fail";
}

function usd(value: number): string {
  return `$${value.toFixed(5)}`;
}
