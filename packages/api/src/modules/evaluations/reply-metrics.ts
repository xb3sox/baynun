import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as z from "zod";

import { percentile } from "../chat/reply-budget";

import type {
  IModelGateway,
  StreamGenerationInput,
  StreamGenerationOutput,
} from "../core/contracts";

/**
 * Per-reply measurement for the live evals (issue #617): time to first
 * token from the turn's start, total reply latency and cost (rewrite,
 * answer, escalated cascade attempts) of every reply a suite plays.
 * Each eval CLI appends its replies as JSON lines to EVAL_REPLY_METRICS_OUT;
 * `eval:replies` reports them against the reply budget.
 */

export const REPLY_BUDGET = {
  /** p95 time to first token the visitor sees, from the turn's start. */
  ttftP95Ms: 800,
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

export type ReplyRecorder = (metric: Omit<ReplyMetric, "suite">) => void;

/** One reply, measured at the turn boundary (docs/QUALITY_GATES.md 3.3.1). */
export interface ReplyTurn {
  /** Adds a model call made before the answer (the query rewrite). */
  addCost(costUsd: number): void;
  /** The answer's call, with its escalated cascade attempts priced. */
  instrument(call: StreamGenerationInput): StreamGenerationInput;
  /** Reads the answer: its first text is the turn's TTFT; adds its cost. */
  readText(stream: StreamGenerationOutput): Promise<string>;
  /** Records the reply; a turn with no text (refused) shows it now. */
  finish(): void;
}

/**
 * Starts measuring one reply when the turn starts, before the query
 * rewrite and retrieval: TTFT runs to the first visible text, latency to
 * the reply's end, and cost sums the rewrite, the answer and any escalated
 * cascade attempt (embeddings are not priced: a fraction of a cent).
 * Without `record` it measures nothing. A turn that throws (token cap,
 * abort) is never finished, so never counted.
 */
export function startReplyTurn(input: {
  record?: ReplyRecorder;
  model: string;
  calculateCost: IModelGateway["calculateCost"];
  now?: () => number;
}): ReplyTurn {
  const now = input.now ?? Date.now;
  const start = now();
  let firstTextMs: number | undefined;
  let costUsd = 0;
  let model = input.model;
  return {
    addCost(cost) {
      costUsd += cost;
    },
    instrument(call) {
      return {
        ...call,
        onCascadeEscalation: async (attempt) => {
          costUsd += input.calculateCost(
            attempt.model,
            attempt.promptTokens,
            attempt.completionTokens,
          );
          await call.onCascadeEscalation?.(attempt);
        },
        onFinish: async (finish) => {
          model = finish.model;
          await call.onFinish?.(finish);
        },
      };
    },
    async readText(stream) {
      let text = "";
      for await (const delta of stream.textStream) {
        if (firstTextMs === undefined && delta) firstTextMs = now() - start;
        text += delta;
      }
      costUsd += (await stream.getMetrics()).estimatedCostUsd;
      return text;
    },
    finish() {
      if (!input.record) return;
      const latencyMs = now() - start;
      input.record({
        model,
        ttftMs: firstTextMs ?? latencyMs,
        latencyMs,
        costUsd,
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
  const costP95Usd = percentile(cost, 95);
  return {
    replies: metrics.length,
    ttftP50Ms: percentile(ttft, 50),
    ttftP95Ms,
    latencyP95Ms: percentile(
      metrics.map((m) => m.latencyMs),
      95,
    ),
    costMeanUsd,
    costP95Usd,
    ttftPass: ttftP95Ms < REPLY_BUDGET.ttftP95Ms,
    costPass: costP95Usd < REPLY_BUDGET.costP95Usd,
  };
}

export function formatReplyMetricsReport(
  metrics: readonly ReplyMetric[],
): string {
  const lines = [
    "## ⏱️ Per-reply latency and cost (#617)",
    "",
    `Budget (docs/QUALITY_GATES.md 3.3.1): TTFT p95 < ${REPLY_BUDGET.ttftP95Ms} ms and cost p95 < $${REPLY_BUDGET.costP95Usd} per reply, both from the turn's start (query rewrite and retrieval included).`,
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
