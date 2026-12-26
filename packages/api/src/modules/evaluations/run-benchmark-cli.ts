import { execSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

import { aiConfig } from "../ai/provider";
import { createDefaultModelGateway } from "../chat/model-gateway";
import {
  appendTrendHistory,
  buildTrendEntry,
  evaluateBenchmarkRegression,
  formatFixtureAnswers,
  formatRagasMarkdownReport,
  goldenSetSchema,
  ragasTrendFileSchema,
  resolveGoldenDatasetPath,
  runGoldenSetBenchmark,
  selectRagasBaseline,
  resolvedEvalModels,
} from "./benchmark-runner";
import {
  createEvalBudget,
  formatBudgetLine,
  formatClaimJudgeReport,
  isCappedRun,
  parseEvalCaps,
  runClaimJudge,
  withTokenBudget,
  withEvalModels,
} from "./live-eval-budget";
import { formatReplyLine, recordReplies } from "./reply-metrics";

import type { RagasTrendEntry } from "./benchmark-runner";
import type { FaithfulnessInput } from "./faithfulness-judge";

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
  const caps = parseEvalCaps(process.argv.slice(2));
  const budget = createEvalBudget(caps.maxTokens);
  const gateway = withTokenBudget(
    createDefaultModelGateway(),
    budget,
    aiConfig.cascadeModel ? 2 : 1,
  );
  const answers: FaithfulnessInput[] = [];

  const replies = recordReplies("ragas");
  const report = await runGoldenSetBenchmark({
    datasetPath: datasetResolved,
    commitSha: resolveCommitSha(),
    maxCases: caps.maxCases,
    gateway,
    onReply: replies.onReply,
    onAnswer: (answer) => answers.push(answer),
  });
  const total = goldenSetSchema.parse(
    JSON.parse(readFileSync(resolveGoldenDatasetPath(datasetResolved), "utf8")),
  ).questions.length;
  // A capped run is report only: never gated or trended.
  const isCapped = isCappedRun(caps, budget) || report.fixtures.length < total;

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
  let markdown = withEvalModels(
    formatRagasMarkdownReport(report, existingTrend, regression),
    resolvedEvalModels({ claimJudge: caps.claimJudge }),
  );
  if (caps.claimJudge) {
    const judged = await runClaimJudge({
      answers,
      gateway,
      model: aiConfig.utilityModel,
      budget,
    });
    const claims = formatClaimJudgeReport(
      "Claim faithfulness — RAGAS set (#604)",
      judged,
    );
    markdown += `\n${claims}`;
    // Also in the job log, which outlives the step summary and artifact.
    process.stdout.write(`${claims}\n`);
  }
  const answerList = formatFixtureAnswers(report.fixtures);
  markdown += `\n${answerList}`;
  process.stdout.write(`${answerList}\n`);
  markdown += formatBudgetLine(budget, {
    run: report.fixtures.length,
    total,
  });
  markdown += formatReplyLine(replies.metrics);
  if (isCapped) {
    markdown += `\nCapped run (${report.fixtures.length} of ${total} questions): report only, no gate or trend.\n`;
  }

  mkdirSync(dirname(reportOutPath), { recursive: true });
  writeFileSync(reportOutPath, markdown, "utf8");

  if (options.updateTrend && regression.passed && !isCapped) {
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

  if (!regression.passed && !isCapped) {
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
