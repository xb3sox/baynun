import { execSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

import {
  appendTrendHistory,
  buildTrendEntry,
  evaluateBenchmarkRegression,
  formatRagasMarkdownReport,
  ragasTrendFileSchema,
  runGoldenSetBenchmark,
  selectRagasBaseline,
} from "./benchmark-runner";

import type { RagasTrendEntry } from "./benchmark-runner";

interface CliOptions {
  reportOut: string;
  trendFile: string;
  datasetPath?: string;
  updateTrend: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  let reportOut = "reports/ragas-benchmark-report.md";
  let trendFile = "docs/fixtures/ragas-benchmark-trend.json";
  let datasetPath: string | undefined;
  let updateTrend = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--report-out" && argv[i + 1]) {
      reportOut = argv[i + 1] ?? reportOut;
      i += 1;
    } else if (arg === "--trend-file" && argv[i + 1]) {
      trendFile = argv[i + 1] ?? trendFile;
      i += 1;
    } else if (arg === "--dataset" && argv[i + 1]) {
      datasetPath = argv[i + 1];
      i += 1;
    } else if (arg === "--update-trend") {
      updateTrend = true;
    }
  }

  return {
    reportOut,
    trendFile,
    datasetPath,
    updateTrend,
  };
}

function resolveCommitSha(): string {
  const fromEnv = process.env.GITHUB_SHA?.trim();
  if (fromEnv) {
    return fromEnv.slice(0, 8);
  }
  try {
    return execSync("git rev-parse --short=8 HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "local";
  }
}

function loadExistingTrend(trendFilePath: string): RagasTrendEntry[] {
  if (!existsSync(trendFilePath)) {
    return [];
  }
  const raw = readFileSync(trendFilePath, "utf8");
  const parsed = ragasTrendFileSchema.parse(JSON.parse(raw));
  return parsed.entries;
}

async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  const repoRoot = resolve(import.meta.dirname, "../../../../..");
  const reportOutPath = resolve(repoRoot, options.reportOut);
  const trendFilePath = resolve(repoRoot, options.trendFile);
  const datasetResolved = options.datasetPath
    ? resolve(repoRoot, options.datasetPath)
    : undefined;

  const existingTrend = loadExistingTrend(trendFilePath);

  const report = await runGoldenSetBenchmark({
    datasetPath: datasetResolved,
    commitSha: resolveCommitSha(),
  });

  // Compare like with like (#624): a live run only against a live baseline.
  const baseline = selectRagasBaseline(
    existingTrend,
    report.generationMode,
    report.datasetVersion,
  );
  const regression = evaluateBenchmarkRegression(
    report.summary,
    baseline,
    undefined,
    report.generationMode,
  );
  const currentEntry = buildTrendEntry(report);
  const trendForReport = appendTrendHistory(existingTrend, currentEntry);
  const markdown = formatRagasMarkdownReport(report, existingTrend, regression);

  mkdirSync(dirname(reportOutPath), { recursive: true });
  writeFileSync(reportOutPath, markdown, "utf8");

  if (options.updateTrend && regression.passed) {
    mkdirSync(dirname(trendFilePath), { recursive: true });
    writeFileSync(
      trendFilePath,
      `${JSON.stringify({ version: 1, entries: trendForReport }, null, 2)}\n`,
      "utf8",
    );
  }

  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (stepSummaryPath) {
    appendFileSync(stepSummaryPath, `${markdown}\n`, "utf8");
  }

  process.stdout.write(
    `Ragas benchmark ${regression.passed ? "PASSED" : "FAILED"}: faithfulness=${report.summary.faithfulness.toFixed(4)} answerRelevance=${report.summary.answerRelevance.toFixed(4)} contextRelevance=${report.summary.contextRelevance.toFixed(4)} citationValidity=${report.summary.citationValidity.toFixed(4)} refusalPrecision=${report.summary.refusalPrecision.toFixed(4)} answerableRate=${report.summary.answerableRate.toFixed(4)}\n`,
  );

  for (const warning of regression.warnings) {
    process.stderr.write(`Warning: ${warning}\n`);
  }

  if (!regression.passed) {
    for (const failure of regression.failures) {
      process.stderr.write(`Regression failure: ${failure}\n`);
    }
    process.exit(1);
  }

  process.exit(0);
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`Ragas benchmark CLI crashed: ${message}\n`);
  process.exit(1);
});
