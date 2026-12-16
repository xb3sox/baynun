import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

import {
  formatReplyMetricsReport,
  parseReplyMetrics,
  resolveReplyMetricsPath,
  summarizeReplies,
} from "./reply-metrics";

/**
 * Per-reply latency and cost report for the live evals (issue #617). No
 * database, no provider call: reads the replies the eval CLIs recorded and
 * reports TTFT p50/p95, latency p95 and cost per reply against the budget.
 * Report only: a budget miss is a warning, never a failed job.
 *
 *   eval:replies -- --in reports/live-evals/replies.jsonl \
 *     --report-out reports/live-evals/reply-metrics.md
 *
 * --in defaults to EVAL_REPLY_METRICS_OUT.
 */

function main(): number {
  const argv = process.argv.slice(2);
  const arg = (name: string) => {
    const at = argv.indexOf(name);
    return at === -1 ? undefined : argv[at + 1];
  };
  const repoRoot = resolve(import.meta.dirname, "../../../../..");
  const input = arg("--in") ?? process.env.EVAL_REPLY_METRICS_OUT?.trim();
  const target = resolve(
    repoRoot,
    arg("--report-out") ?? "reports/reply-metrics-report.md",
  );
  const path = input ? resolveReplyMetricsPath(input) : undefined;
  const metrics =
    path && existsSync(path)
      ? parseReplyMetrics(readFileSync(path, "utf8"))
      : [];

  const markdown = formatReplyMetricsReport(metrics);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, markdown, "utf8");
  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (stepSummaryPath) appendFileSync(stepSummaryPath, `${markdown}\n`, "utf8");
  process.stdout.write(markdown);

  const overall = summarizeReplies(metrics);
  if (metrics.length > 0 && !(overall.ttftPass && overall.costPass)) {
    process.stderr.write(
      "::warning::Live evals missed the reply budget (#617): see the per-reply table.\n",
    );
  }
  return 0;
}

process.exit(main());
