import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

import { goldenRunFromReport, goldenSetFailures } from "../ai/golden-gate";
import {
  compareChunkContext,
  formatChunkContextComparison,
} from "./chunk-context-eval";
import { formatClarifyScoreTable } from "./clarify-eval";
import { reserveEstimate } from "./eval-budget";
import {
  checkDialectGate,
  DEFAULT_GATE_TOLERANCE,
  dialectBaselineFromReport,
  formatGateResult,
  loadEvalBaseline,
  toGenerationMode,
  writeEvalBaseline,
} from "./eval-gate";
import {
  buildExternalAnswersTemplate,
  externalAnswersSchema,
  formatArabicScoreTable,
  loadArabicDialectSet,
  responsesFromExternalAnswers,
  scoreArabicDialectRun,
} from "./golden-arabic";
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
import {
  createRerankStats,
  formatRerankerComparison,
  snapshotRerankStats,
  summarizeRerankerRun,
  withRerankStats,
} from "./reranker-eval";

import type { ClarifyBenchmarkReport } from "./clarify-eval";
import type { EvalModels } from "./eval-budget";
import type { FaithfulnessInput } from "./faithfulness-judge";
import type { ArabicBenchmarkReport } from "./golden-arabic";

/**
 * Saudi dialect benchmark CLI (issue #42).
 *
 *   eval:ar                                   Wasil pipeline (needs Postgres)
 *   eval:ar -- --answers-template <file>      write an empty answers file
 *   eval:ar -- --answers <file>               score answers from another product
 *   eval:ar -- --model <id>                   pipeline with that catalog model
 *                                             (issue #534: the golden-set gate)
 *
 * Live spend cap (#602/#604), pipeline runs only: --max-cases <n> (n dialect cases
 * spread over dialects, first n clarify cases), --max-tokens <n>, --claim-judge
 * (claim-level faithfulness of the answers, #604). A capped run is report only.
 * --chunk-context-compare (#623): runs the dialect set again with chunks
 * embedded with their title + heading and reports grounding off vs on
 * against the keep target; the main report stays the run without it.
 * --reranker-compare (#605): runs the dialect set again with each live
 * reranker (`llm`, `embedding`) and reports grounding, Arabic → English
 * grounding, p95 rerank latency and cost vs off; same token cap.
 *
 * Options: --dataset <file>, --report-out <file> (default
 * reports/arabic-dialect-report.md), --baseline <file> (default
 * docs/fixtures/eval-baseline.json). Paths are relative to the repo root.
 *
 * Gate (issue #614): a pipeline run is checked against the baseline of its
 * generation mode and exits 1 on a drop below the thresholds; a mode with no
 * baseline is report only. `--record-baseline` stores the run as the
 * baseline of its mode instead of checking it.
 */

interface CliOptions {
  reportOut: string;
  datasetPath?: string;
  answersPath?: string;
  templatePath?: string;
  model?: string;
  baselinePath?: string;
  recordBaseline: boolean;
  system: string;
}

function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    reportOut: "reports/arabic-dialect-report.md",
    system: "chatbase",
    recordBaseline: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--record-baseline") {
      options.recordBaseline = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined) break;
    const arg = argv[i];
    if (arg === "--report-out") options.reportOut = value;
    else if (arg === "--dataset") options.datasetPath = value;
    else if (arg === "--answers") options.answersPath = value;
    else if (arg === "--answers-template") options.templatePath = value;
    else if (arg === "--system") options.system = value;
    else if (arg === "--model") options.model = value;
    else if (arg === "--baseline") options.baselinePath = value;
    else continue;
    i += 1;
  }
  return options;
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

/** Resolves to the exit code: 1 when the gate failed. */
async function main(): Promise<number> {
  const options = parseCliArgs(process.argv.slice(2));
  const repoRoot = resolve(import.meta.dirname, "../../../../..");
  const datasetPath = options.datasetPath
    ? resolve(repoRoot, options.datasetPath)
    : undefined;

  if (options.templatePath) {
    const { dataset } = loadArabicDialectSet(datasetPath);
    const target = resolve(repoRoot, options.templatePath);
    const template = buildExternalAnswersTemplate(dataset, options.system);
    writeFile(target, `${JSON.stringify(template, null, 2)}\n`);
    process.stdout.write(
      `Wrote ${template.answers.length} empty answers to ${target}\n`,
    );
    return 0;
  }

  let report: ArabicBenchmarkReport;
  const caps = parseEvalCaps(process.argv.slice(2));
  // Fewer cases than the baseline's: report only, never gated or recorded.
  let isCapped = false;
  let extra = "";
  // Clarifying questions (issue #622): pipeline runs only.
  let clarify: ClarifyBenchmarkReport | null = null;
  // Pipeline runs only: external answers name their own system.
  let models: EvalModels | null = null;
  let replyLine = "";
  if (options.answersPath) {
    const { dataset, chunks } = loadArabicDialectSet(datasetPath);
    const external = externalAnswersSchema.parse(
      JSON.parse(readFileSync(resolve(repoRoot, options.answersPath), "utf8")),
    );
    if (external.datasetVersion !== dataset.version) {
      throw new Error(
        `Answers are for ${external.datasetVersion}, dataset is ${dataset.version}`,
      );
    }
    report = scoreArabicDialectRun({
      system: external.system,
      generationMode: "manual",
      dataset,
      chunks,
      responses: responsesFromExternalAnswers(external),
    });
  } else {
    // Loaded lazily: only the pipeline run needs the database.
    const { resolvedEvalModels, runArabicDialectBenchmark } =
      await import("./benchmark-runner");
    models = resolvedEvalModels({
      chatModel: options.model,
      claimJudge: caps.claimJudge,
    });
    // --no-query-rewrite: the pipeline without the first-turn rewrite
    // (issue #616), to compare a run with and without it.
    const { aiConfig } = await import("../ai/provider");
    const { createDefaultModelGateway } = await import("../chat/model-gateway");
    const budget = createEvalBudget(caps.maxTokens);
    const gateway = withTokenBudget(
      createDefaultModelGateway(),
      budget,
      aiConfig.cascadeModel ? 2 : 1,
    );
    const answers: FaithfulnessInput[] = [];
    const replies = recordReplies("arabic");
    const compareChunks = process.argv.includes("--chunk-context-compare");
    const compareRerankers = process.argv.includes("--reranker-compare");
    // #605: the off baseline is the main run, timed through the pass-through.
    const offStats = createRerankStats();
    let offDialectStats = offStats;
    const { createPassThroughReranker, RERANK_TIMEOUT_MS } =
      await import("../retrieval/rerank");
    const run = await runArabicDialectBenchmark({
      datasetPath,
      model: options.model,
      queryRewrite: !process.argv.includes("--no-query-rewrite"),
      ...(compareChunks ? { chunkContext: false } : {}),
      ...(compareRerankers
        ? {
            reranker: withRerankStats(createPassThroughReranker(), offStats, {
              timeoutMs: RERANK_TIMEOUT_MS,
            }),
            onDialectCasesDone: () => {
              offDialectStats = snapshotRerankStats(offStats);
            },
          }
        : {}),
      maxCases: caps.maxCases,
      budget,
      gateway,
      onReply: replies.onReply,
      onAnswer: (answer) => answers.push(answer),
    });
    report = run;
    replyLine = formatReplyLine(replies.metrics);
    clarify = run.clarify;
    const total = loadArabicDialectSet(datasetPath).dataset.cases.length;
    isCapped = isCappedRun(caps, budget) || run.cases.length < total;
    if (caps.claimJudge) {
      const judged = await runClaimJudge({
        answers,
        gateway,
        model: aiConfig.utilityModel,
        budget,
      });
      extra += `\n${formatClaimJudgeReport("Claim faithfulness — Arabic set (#604)", judged)}`;
    }
    if (compareChunks) {
      // Same cases and token cap; its replies are not in the #617 table.
      const withContext = await runArabicDialectBenchmark({
        datasetPath,
        model: options.model,
        queryRewrite: !process.argv.includes("--no-query-rewrite"),
        chunkContext: true,
        maxCases: caps.maxCases,
        budget,
        gateway,
      });
      // A token cap hit mid-run leaves fewer cases: not a fair comparison.
      extra +=
        run.cases.length > 0 && withContext.cases.length === run.cases.length
          ? formatChunkContextComparison(compareChunkContext(run, withContext))
          : `\n_Chunk-context experiment (#623): stopped by the token cap after ${withContext.cases.length} of ${run.cases.length} cases; no verdict._\n`;
    }
    if (compareRerankers) {
      extra += await runRerankerComparison({
        datasetPath,
        model: options.model,
        queryRewrite: !process.argv.includes("--no-query-rewrite"),
        maxCases: caps.maxCases,
        budget,
        gateway,
        baseline: run,
        offDialectStats: () => offDialectStats,
      });
    }
    extra += formatBudgetLine(budget, { run: run.cases.length, total });
  }

  let markdown = [
    formatArabicScoreTable(report),
    ...(clarify ? [formatClarifyScoreTable(clarify)] : []),
  ].join("\n");
  if (models) markdown = withEvalModels(markdown, models);
  markdown += extra + replyLine;
  let exitCode = 0;
  if (isCapped) {
    markdown += `\nCapped run (${report.cases.length} cases): report only, no gate or baseline.\n`;
  } else if (options.model && !options.answersPath) {
    // Issue #534: a catalog model is judged by the golden-set gate, not
    // against the platform model's baseline.
    markdown += goldenGateVerdict(options.model, report);
  } else if (!options.answersPath) {
    // Only a Wasil pipeline run is gated: hand-collected answers are not.
    const baselinePath = options.baselinePath
      ? resolve(repoRoot, options.baselinePath)
      : undefined;
    const baseline = loadEvalBaseline(baselinePath);
    const mode = toGenerationMode(report.generationMode);
    if (options.recordBaseline) {
      baseline.dialect[mode] = dialectBaselineFromReport(report, {
        tolerance: DEFAULT_GATE_TOLERANCE[mode],
        recordedAt: report.timestamp,
      });
      writeEvalBaseline(baseline, baselinePath);
      markdown += `\nRecorded this run as the \`${mode}\` baseline.\n`;
    } else {
      const gate = checkDialectGate(report, baseline.dialect[mode]);
      markdown += `\n${formatGateResult(`Dialect gate (${mode})`, gate)}`;
      if (gate.status === "failed") exitCode = 1;
    }
  }

  writeFile(resolve(repoRoot, options.reportOut), markdown);
  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (stepSummaryPath) appendFileSync(stepSummaryPath, `${markdown}\n`, "utf8");
  process.stdout.write(markdown);
  return exitCode;
}

/**
 * #605: the dialect set with each live reranker, same cases and token cap
 * as the off baseline. LLM rerank tokens are charged to the cap.
 */
async function runRerankerComparison(input: {
  datasetPath?: string;
  model?: string;
  queryRewrite: boolean;
  maxCases?: number;
  budget: ReturnType<typeof createEvalBudget>;
  gateway: Parameters<typeof withTokenBudget>[0];
  baseline: ArabicBenchmarkReport;
  /** The off baseline's stats over its dialect cases only. */
  offDialectStats: () => ReturnType<typeof createRerankStats>;
}): Promise<string> {
  const { runArabicDialectBenchmark } = await import("./benchmark-runner");
  const { createRerankerForMode, liveRerankerMode } =
    await import("../retrieval/default-reranker");
  const {
    LLM_RERANK_MAX_OUTPUT_TOKENS,
    LLM_RERANK_SYSTEM,
    rerankCandidateCount,
  } = await import("../retrieval/rerankers");
  const { RERANK_TIMEOUT_MS } = await import("../retrieval/rerank");
  const { DEFAULT_RETRIEVAL_LIMIT } =
    await import("../retrieval/retrieval-service");
  const { chunks, dataset } = loadArabicDialectSet(input.datasetPath);
  // Arabic question → English source: an expected chunk has no Arabic script.
  const englishChunks = new Set(
    chunks.filter((c) => !/[\u0600-\u06FF]/.test(c.content)).map((c) => c.id),
  );
  const arEnCaseIds = new Set(
    dataset.cases
      .filter((c) => c.expected.some((id) => englishChunks.has(id)))
      .map((c) => c.id),
  );
  const off = summarizeRerankerRun({
    mode: "off",
    report: input.baseline,
    stats: input.offDialectStats(),
    arEnCaseIds,
  });
  const candidates = [];
  const notes: string[] = [];
  for (const mode of ["llm", "embedding"] as const) {
    if (liveRerankerMode(mode) === "off") {
      notes.push(`_Reranker \`${mode}\`: provider not live, skipped._`);
      continue;
    }
    const stats = createRerankStats();
    // Reserved before each call (an upper bound: every candidate in full
    // plus the output cap), so the token cap holds; never charged after.
    const reranker = createRerankerForMode(mode, {
      onCost: (cost) => {
        stats.costUsd += cost.costUsd;
      },
    });
    // Reserved before each call: the full prompt (every candidate untrimmed,
    // passage labels) by the gateway's conservative estimator plus the output
    // cap, so the token cap holds; never charged after.
    const reserve = (rerank: {
      query: string;
      candidates: { content: string }[];
    }) =>
      input.budget.tryReserve(
        reserveEstimate([
          LLM_RERANK_SYSTEM,
          [
            `Question: ${rerank.query}`,
            "",
            ...rerank.candidates.map((c, i) => `[${i + 1}] ${c.content}`),
          ].join("\n"),
        ]) + LLM_RERANK_MAX_OUTPUT_TOKENS,
      );
    // Dialect cases only: the clarify set after them uses the same reranker.
    let dialectStats = stats;
    const run = await runArabicDialectBenchmark({
      datasetPath: input.datasetPath,
      model: input.model,
      maxCases: input.maxCases,
      budget: input.budget,
      gateway: input.gateway,
      queryRewrite: input.queryRewrite,
      reranker: withRerankStats(reranker, stats, {
        timeoutMs: RERANK_TIMEOUT_MS,
        reserve,
      }),
      rerankCandidates: rerankCandidateCount(mode, DEFAULT_RETRIEVAL_LIMIT),
      onDialectCasesDone: () => {
        dialectStats = snapshotRerankStats(stats);
      },
    });
    // A token cap hit mid-run leaves fewer cases: not a fair comparison.
    if (run.cases.length !== input.baseline.cases.length) {
      notes.push(
        `_Reranker \`${mode}\`: stopped by the token cap after ${run.cases.length} of ${input.baseline.cases.length} cases; no verdict._`,
      );
      continue;
    }
    candidates.push(
      summarizeRerankerRun({
        mode,
        report: run,
        stats: dialectStats,
        arEnCaseIds,
      }),
    );
  }
  return (
    formatRerankerComparison(off, candidates) +
    (notes.length > 0 ? `\n${notes.join("\n")}\n` : "")
  );
}

/**
 * Issue #534: whether the run lets the model join the catalog, and the
 * record to paste on its entry in modules/ai/model-catalog.ts.
 */
function goldenGateVerdict(
  model: string,
  report: ArabicBenchmarkReport,
): string {
  const run = goldenRunFromReport(report);
  const failures = goldenSetFailures(model, run);
  if (failures.length > 0) {
    return `\nGolden-set gate for ${model}: FAIL (${failures.join("; ")})\n`;
  }
  return [
    "",
    `Golden-set gate for ${model}: PASS. Add to its entry in packages/api/src/modules/ai/model-catalog.ts:`,
    `goldenRun: ${JSON.stringify(run, null, 2)},`,
    "",
  ].join("\n");
}

main()
  .then((exitCode) => process.exit(exitCode))
  .catch((error: unknown) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`Arabic dialect benchmark crashed: ${message}\n`);
    process.exit(1);
  });
