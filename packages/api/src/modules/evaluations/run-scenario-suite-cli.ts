import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import {
  checkScenarioGate,
  DEFAULT_GATE_TOLERANCE,
  formatGateResult,
  loadEvalBaseline,
  scenarioBaselineFromReport,
  writeEvalBaseline,
} from "./eval-gate";
import { formatScenarioSuiteTable, runScenarioSuite } from "./scenario-suite";

/**
 * Scenario eval suite CLI (issue #614). Needs Postgres.
 *
 *   eval:scenarios                         play the suite, gate it (exit 1 on a drop)
 *   eval:scenarios -- --record-baseline    store this run as its mode's baseline
 *
 * Options: --report-out <file> (default reports/scenario-suite-report.md),
 * --baseline <file> (default docs/fixtures/eval-baseline.json). Paths are
 * relative to the repo root. CI gates the same suite in `pnpm test`
 * (src/test/eval-gate.test.ts) on the fake provider.
 */

interface CliOptions {
  reportOut: string;
  baselinePath?: string;
  recordBaseline: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    reportOut: "reports/scenario-suite-report.md",
    recordBaseline: false,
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
  const report = await runScenarioSuite();
  const mode = report.generationMode;

  let markdown = formatScenarioSuiteTable(report);
  let exitCode = 0;
  if (options.recordBaseline) {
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

  const target = resolve(repoRoot, options.reportOut);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, markdown, "utf8");
  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (stepSummaryPath) appendFileSync(stepSummaryPath, `${markdown}\n`, "utf8");
  process.stdout.write(markdown);
  return exitCode;
}

main()
  .then((exitCode) => process.exit(exitCode))
  .catch((error: unknown) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`Scenario suite crashed: ${message}\n`);
    process.exit(1);
  });
