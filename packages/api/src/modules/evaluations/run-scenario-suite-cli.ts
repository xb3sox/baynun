import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { aiConfig } from "../ai/provider";
import { createDefaultModelGateway } from "../chat/model-gateway";
import { resolvedEvalModels } from "./benchmark-runner";
import {
  checkScenarioGate,
  DEFAULT_GATE_TOLERANCE,
  formatGateResult,
  loadEvalBaseline,
  scenarioBaselineFromReport,
  writeEvalBaseline,
} from "./eval-gate";
import {
  createEvalBudget,
  formatBudgetLine,
  isCappedRun,
  isEvalBudgetError,
  parseEvalCaps,
  withTokenBudget,
  withEvalModels,
} from "./live-eval-budget";
import { formatReplyLine, recordReplies } from "./reply-metrics";
import {
  formatConsistencyTable,
  formatScenarioSuiteTable,
  loadScenarioSuite,
  runScenarioSuiteRepeated,
} from "./scenario-suite";

/**
 * Scenario eval suite CLI (issue #614). Needs Postgres.
 *
 *   eval:scenarios                         play the suite, gate it (exit 1 on a drop)
 *   eval:scenarios -- --record-baseline    store this run as its mode's baseline
 *   eval:scenarios -- --repeat 5           play it 5 times, report pass-all-5 (#602)
 *   eval:scenarios -- --max-cases 3 --max-tokens 50000
 *                                          live spend cap: first 3 scenarios, token
 *                                          cap; a capped run is report only (no gate)
 *
 * Options: --report-out <file> (default reports/scenario-suite-report.md),
 * --baseline <file> (default docs/fixtures/eval-baseline.json), --repeat <k> (default 1;
 * the gate and baseline use the first run). Paths are
 * relative to the repo root. CI gates the same suite in `pnpm test`
 * (src/test/eval-gate.test.ts) on the fake provider.
 */

interface CliOptions {
  reportOut: string;
  baselinePath?: string;
  recordBaseline: boolean;
  repeat: number;
}

function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    reportOut: "reports/scenario-suite-report.md",
    recordBaseline: false,
    repeat: 1,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--record-baseline") {
      options.recordBaseline = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined) break;
    if (arg === "--report-out") options.reportOut = value;
    else if (arg === "--baseline") options.baselinePath = value;
    else if (arg === "--repeat") options.repeat = Number(value);
    else continue;
    i += 1;
  }
  return options;
}

/** Resolves to the exit code: 1 when the gate failed. */
async function main(): Promise<number> {
  const options = parseCliArgs(process.argv.slice(2));
  const repoRoot = resolve(import.meta.dirname, "../../../../..");
  const baselinePath = options.baselinePath
    ? resolve(repoRoot, options.baselinePath)
    : undefined;
  const baseline = loadEvalBaseline(baselinePath);
  const caps = parseEvalCaps(process.argv.slice(2));
  const budget = createEvalBudget(caps.maxTokens);
  const total = loadScenarioSuite().suite.scenarios.length;
  const target = resolve(repoRoot, options.reportOut);
  const replies = recordReplies("scenarios");
  let suiteRun: Awaited<ReturnType<typeof runScenarioSuiteRepeated>>;
  try {
    suiteRun = await runScenarioSuiteRepeated(options.repeat, {
      maxCases: caps.maxCases,
      budget,
      onReply: replies.onReply,
      gateway: withTokenBudget(
        createDefaultModelGateway(),
        budget,
        aiConfig.cascadeModel ? 2 : 1,
      ),
    });
  } catch (error) {
    if (!isEvalBudgetError(error)) throw error;
    writeReport(
      target,
      `## Scenario suite\n\nThe token cap was reached before one full run finished: raise max_tokens or lower max_cases.\n${formatBudgetLine(budget, { run: 0, total })}`,
    );
    return 1;
  }
  const { reports, consistency } = suiteRun;
  const [report] = reports;
  if (!report) throw new Error("The scenario suite produced no run");
  const mode = report.generationMode;
  // A capped run is report only: never gated or recorded as a baseline.
  const isCapped = isCappedRun(caps, budget) || report.results.length < total;

  let markdown = withEvalModels(
    formatScenarioSuiteTable(report),
    resolvedEvalModels(),
  );
  if (consistency.k > 1) markdown += `\n${formatConsistencyTable(consistency)}`;
  markdown += formatBudgetLine(budget, {
    run: report.results.length,
    total,
  });
  markdown += formatReplyLine(replies.metrics);
  if (reports.length < options.repeat) {
    markdown += `\n_Repeats stopped on the token cap: ${reports.length} of ${options.repeat} runs._\n`;
  }
  let exitCode = 0;
  if (isCapped) {
    markdown += `\nCapped run (${report.results.length} of ${total} scenarios): report only, no gate or baseline.\n`;
  } else if (options.recordBaseline) {
    baseline.scenarios[mode] = scenarioBaselineFromReport(report, {
      tolerance: DEFAULT_GATE_TOLERANCE[mode],
      recordedAt: new Date().toISOString(),
    });
    writeEvalBaseline(baseline, baselinePath);
    markdown += `\nRecorded this run as the \`${mode}\` baseline.\n`;
  } else {
    const gate = checkScenarioGate(report, baseline.scenarios[mode]);
    markdown += `\n${formatGateResult(`Scenario gate (${mode})`, gate)}`;
    if (gate.status === "failed") exitCode = 1;
  }

  writeReport(target, markdown);
  return exitCode;
}

function writeReport(target: string, markdown: string): void {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, markdown, "utf8");
  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (stepSummaryPath) appendFileSync(stepSummaryPath, `${markdown}\n`, "utf8");
  process.stdout.write(markdown);
}

main()
  .then((exitCode) => process.exit(exitCode))
  .catch((error: unknown) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`Scenario suite crashed: ${message}\n`);
    process.exit(1);
  });
