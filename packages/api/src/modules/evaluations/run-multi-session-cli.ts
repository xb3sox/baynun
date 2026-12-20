import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { aiConfig } from "../ai/provider";
import { createDefaultModelGateway } from "../chat/model-gateway";
import { resolvedEvalModels } from "./benchmark-runner";
import {
  createEvalBudget,
  formatBudgetLine,
  parseEvalCaps,
  withTokenBudget,
  withEvalModels,
} from "./live-eval-budget";
import { formatReplyLine, recordReplies } from "./reply-metrics";
import { summarizeMultiSession } from "./scenario-sessions";
import {
  formatMultiSessionTable,
  loadMultiSessionSuite,
  runMultiSessionSuite,
} from "./scenario-sessions-suite";

import type { MultiSessionReport } from "./scenario-sessions-suite";

/**
 * Multi-session suite CLI (issues #601, #603): plays the returning contacts
 * with contact memory off, then on, and reports both. Needs Postgres. A
 * live run (paid) goes only through the `live_evals` workflow_dispatch of
 * ragas-benchmark.yml, under its caps; CI runs the suite offline in
 * `pnpm test` (src/test/multi-session-eval.test.ts).
 *
 *   eval:sessions -- --max-cases 2 --max-tokens 50000 [--report-out <file>]
 *
 * The token cap is split evenly between the two runs, so memory off is not
 * starved by memory on; the comparison covers only the contacts both runs
 * finished. Each run's table is written as soon as it ends. Report only: no
 * gate or baseline.
 */

function reportOut(argv: string[]): string {
  const index = argv.indexOf("--report-out");
  const value = index === -1 ? undefined : argv[index + 1];
  return value ?? "reports/multi-session-report.md";
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const caps = parseEvalCaps(argv);
  const total = loadMultiSessionSuite().suite.scenarios.length;
  const perRun =
    caps.maxTokens === undefined ? undefined : Math.floor(caps.maxTokens / 2);
  const target = resolve(
    import.meta.dirname,
    "../../../../..",
    reportOut(argv),
  );
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, "", "utf8");
  const reports: MultiSessionReport[] = [];
  for (const memory of [false, true]) {
    const budget = createEvalBudget(perRun);
    const replies = recordReplies(`sessions (memory ${memory ? "on" : "off"})`);
    const report = await runMultiSessionSuite({
      memory,
      maxCases: caps.maxCases,
      budget,
      onReply: replies.onReply,
      gateway: withTokenBudget(
        createDefaultModelGateway(),
        budget,
        aiConfig.cascadeModel ? 2 : 1,
      ),
    });
    reports.push(report);
    writeReport(
      target,
      `${withEvalModels(formatMultiSessionTable(report), resolvedEvalModels())}${formatBudgetLine(
        budget,
        {
          run: report.scores.length,
          total,
        },
      )}${formatReplyLine(replies.metrics)}\n`,
    );
  }
  const [off, on] = reports;
  if (!off || !on) return;
  // Compare like with like: a run stopped on its cap scores fewer contacts.
  const shared = Math.min(off.scores.length, on.scores.length);
  const offSummary = summarizeMultiSession(off.scores.slice(0, shared));
  const onSummary = summarizeMultiSession(on.scores.slice(0, shared));
  writeReport(
    target,
    [
      `## Memory on vs off (${shared} of ${total} contacts, played by both)`,
      "",
      "| Metric | Off | On |",
      "| :--- | :---: | :---: |",
      `| Repetition rate (lower is better) | ${offSummary.repetitionRate} | ${onSummary.repetitionRate} |`,
      `| Memory recall | ${offSummary.recallRate} | ${onSummary.recallRate} |`,
      `| Reflections stored (whole run) | - | ${on.reflections.stored} of ${on.reflections.attempted} |`,
      "",
    ].join("\n"),
  );
}

function writeReport(target: string, markdown: string): void {
  appendFileSync(target, markdown, "utf8");
  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (stepSummaryPath) appendFileSync(stepSummaryPath, `${markdown}\n`, "utf8");
  process.stdout.write(markdown);
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`Multi-session suite crashed: ${message}\n`);
    process.exit(1);
  });
