import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

import { canonicalChatModelId, parseChatModelId } from "../ai/model-id";
import {
  aiConfig,
  isChatLive,
  isModelProviderConfigured,
  modelPrice,
} from "../ai/provider";
import { createDefaultModelGateway } from "../chat/model-gateway";
import {
  goldenSetSchema,
  resolveGoldenDatasetPath,
  resolvedEvalModels,
  runArabicDialectBenchmark,
  runGoldenSetBenchmark,
} from "./benchmark-runner";
import {
  checkCascadeRun,
  createCascadeArmStats,
  formatCascadeModelFailure,
  formatCascadeReport,
  isCascadeModelError,
  withCascadeArm,
} from "./cascade-eval";
import { loadClarifySet } from "./clarify-eval";
import { loadArabicDialectSet } from "./golden-arabic";
import {
  capCases,
  createEvalBudget,
  formatBudgetLine,
  parseEvalCaps,
  withTokenBudget,
  withEvalModels,
} from "./live-eval-budget";
import { formatReplyLine, recordReplies } from "./reply-metrics";

import type { IModelGateway } from "../core/contracts";
import type {
  CascadeArm,
  CascadeQuality,
  CascadeSetResult,
} from "./cascade-eval";
import type { EvalBudget } from "./live-eval-budget";
import type { ReplyMetric } from "./reply-metrics";

/**
 * Model cascade eval CLI (issue #610). Needs Postgres. Plays the RAGAS and
 * Arabic sets with the agent's model alone and with the cascade on, then
 * reports the quality delta, escalation rate, cost and latency. Report only:
 * never gated.
 *
 *   eval:cascade -- --cascade-model gpt-5.6-luna --max-cases 5 --max-tokens 400000
 *
 * --cascade-model defaults to AI_CASCADE_MODEL. Skipped (exit 0) with no
 * cascade model, the chat model itself, or an offline chat; not run (exit 1)
 * when the cascade model's provider is not configured, it has no price, or
 * any of its calls fails (API error, timeout: the run stops at once). --max-tokens is split: a third for the strong arm, the
 * rest for the cascade arm (which can call two models a turn).
 * --report-out <file> defaults to reports/cascade-eval-report.md.
 */

interface CliOptions {
  reportOut: string;
  cascadeModel?: string;
}

function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    reportOut: "reports/cascade-eval-report.md",
    cascadeModel: aiConfig.cascadeModel,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i + 1];
    if (value === undefined) break;
    if (argv[i] === "--report-out") options.reportOut = value;
    else if (argv[i] === "--cascade-model") options.cascadeModel = value;
    else continue;
    i += 1;
  }
  return options;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const options = parseCliArgs(argv);
  const caps = parseEvalCaps(argv);
  const repoRoot = resolve(import.meta.dirname, "../../../../..");
  const target = resolve(repoRoot, options.reportOut);
  const strongModel = aiConfig.chatModel;

  const { cascadeModel } = options;
  const check = checkCascadeRun({
    cascadeModel,
    strongModel,
    isLive: isChatLive(),
    isProviderConfigured: (model) =>
      isModelProviderConfigured(parseChatModelId(model).provider),
    hasPrice: (model) => modelPrice(model) !== undefined,
    canonical: canonicalChatModelId,
  });
  if (check || !cascadeModel) {
    const reason = check?.reason ?? "no cascade model";
    const verdict = check?.kind === "invalid" ? "Not run" : "Skipped";
    writeReport(
      target,
      `## Model cascade vs always-strong (#610)\n\n${verdict}: ${reason}.\n`,
    );
    return check?.kind === "invalid" ? 1 : 0;
  }

  const strongShare =
    caps.maxTokens === undefined ? undefined : Math.floor(caps.maxTokens / 3);
  const budgets: Record<CascadeArm, EvalBudget> = {
    strong: createEvalBudget(strongShare),
    cascade: createEvalBudget(
      caps.maxTokens === undefined || strongShare === undefined
        ? undefined
        : caps.maxTokens - strongShare,
    ),
  };
  const base = createDefaultModelGateway();
  const arms = (["strong", "cascade"] as const).map((arm) => {
    const stats = createCascadeArmStats(arm);
    const gateway: IModelGateway = withCascadeArm(
      withTokenBudget(base, budgets[arm], arm === "cascade" ? 2 : 1),
      { cascadeModel: arm === "cascade" ? cascadeModel : undefined, stats },
    );
    return { arm, stats, gateway };
  });

  const ragas: Partial<Record<CascadeArm, CascadeQuality>> = {};
  const arabic: Partial<Record<CascadeArm, CascadeQuality>> = {};
  const replyMetrics: Partial<Record<CascadeArm, ReplyMetric[]>> = {};
  async function playArm(arm: CascadeArm, gateway: IModelGateway) {
    const replies = recordReplies(`cascade (${arm} arm)`);
    replyMetrics[arm] = replies.metrics;
    const { onReply } = replies;
    const golden = await runGoldenSetBenchmark({
      maxCases: caps.maxCases,
      gateway,
      onReply,
    });
    ragas[arm] = {
      cases: golden.fixtures.length,
      metrics: {
        faithfulness: golden.summary.faithfulness,
        answerRelevance: golden.summary.answerRelevance,
        citationValidity: golden.summary.citationValidity,
        refusalPrecision: golden.summary.refusalPrecision,
        overallPassRate: golden.summary.overallPassRate,
      },
    };
    const dialect = await runArabicDialectBenchmark({
      maxCases: caps.maxCases,
      gateway,
      budget: budgets[arm],
      onReply,
    });
    // The clarify cases run through the same gateway: counted with the set,
    // so arms cut short there are flagged as unequal.
    arabic[arm] = {
      cases: dialect.cases.length + dialect.clarify.cases.length,
      metrics: {
        grounding: dialect.overall.grounding,
        refusal: dialect.overall.refusal,
        languageMatch: dialect.overall.languageMatch,
        clarifyDecision: dialect.clarify.decision,
      },
    };
  }

  const failed = (errors: readonly string[]) => {
    process.stderr.write(
      `::error::Cascade model ${cascadeModel} failed: ${errors[0]}\n`,
    );
    writeReport(target, formatCascadeModelFailure(cascadeModel, errors));
    return 1;
  };
  // Arms run one after the other: each set's two arms see the same cases.
  for (const { arm, gateway, stats } of arms) {
    try {
      await playArm(arm, gateway);
    } catch (error) {
      // Another error after a cascade-model failure: report the cause first.
      if (stats.modelErrors.length > 0) failed(stats.modelErrors);
      if (!isCascadeModelError(error)) throw error;
      return 1;
    }
    if (stats.modelErrors.length > 0) return failed(stats.modelErrors);
  }

  const [strong, cascade] = arms;
  if (!strong || !cascade) throw new Error("Both arms must run");
  const results: CascadeSetResult[] = [
    { set: "RAGAS set", data: ragas },
    { set: "Arabic set (dialect + clarify)", data: arabic },
  ].map(({ set, data }) => {
    if (!data.strong || !data.cascade)
      throw new Error(`${set}: an arm is missing`);
    // The arm stats cover both sets: shown with each set for reading ease.
    return {
      set,
      strong: { stats: strong.stats, quality: data.strong },
      cascade: { stats: cascade.stats, quality: data.cascade },
    };
  });

  let markdown = withEvalModels(
    formatCascadeReport(results, cascadeModel, strongModel),
    resolvedEvalModels(),
  );
  if (cascade.stats.generations > 0 && cascade.stats.cheapAnswered === 0) {
    process.stderr.write(
      `::warning::Cascade model ${cascadeModel} answered no reply: the cascade arm measured only the fallback.\n`,
    );
    markdown +=
      "\n⚠️ The cascade model answered no reply: the cascade arm measured only the agent's-model fallback.\n";
  }
  markdown +=
    "\n_Generations, cost, latency and escalations are totals over both sets per arm._\n";
  // Requested cases: --max-cases per set (dialects spread, same count).
  const total =
    capCases(
      goldenSetSchema.parse(
        JSON.parse(readFileSync(resolveGoldenDatasetPath(), "utf8")),
      ).questions,
      caps.maxCases,
    ).length +
    capCases(loadArabicDialectSet().dataset.cases, caps.maxCases).length +
    capCases(loadClarifySet().dataset.cases, caps.maxCases).length;
  markdown += formatBudgetLine(budgets.strong, {
    run: (ragas.strong?.cases ?? 0) + (arabic.strong?.cases ?? 0),
    total,
  }).replace("_Spend:", "_Strong arm spend:");
  markdown += formatBudgetLine(budgets.cascade, {
    run: (ragas.cascade?.cases ?? 0) + (arabic.cascade?.cases ?? 0),
    total,
  }).replace("_Spend:", "_Cascade arm spend:");
  markdown += formatReplyLine(
    replyMetrics.strong ?? [],
    "Per reply, strong arm",
  );
  markdown += formatReplyLine(
    replyMetrics.cascade ?? [],
    "Per reply, cascade arm",
  );
  writeReport(target, markdown);
  return 0;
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
    process.stderr.write(`Cascade eval crashed: ${message}\n`);
    process.exit(1);
  });
