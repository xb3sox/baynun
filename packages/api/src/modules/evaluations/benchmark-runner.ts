import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as z from "zod";

import { eq } from "@workspace/db";
import {
  agent,
  dataSource,
  documentChunk,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";
import { generateId } from "@workspace/shared/utils";

import { goldenRunGenerationMode } from "../ai/golden-gate";
import { parseChatModelId } from "../ai/model-id";
import {
  aiConfig,
  configuredEmbeddingOrigin,
  isChatLive,
  isEmbeddingLive,
} from "../ai/provider";
import {
  isClarifyReply,
  isUnderspecifiedMessage,
  isWeakClarifyTurn,
  weakTurnOverride,
} from "../chat/clarify";
import { deterministicClarify } from "../chat/clarify-options";
import { parseDirectives } from "../chat/directives";
import { screenRetrievedChunks } from "../chat/injection-guard";
import { createDefaultModelGateway } from "../chat/model-gateway";
import { buildGroundedSystemPrompt } from "../chat/prompt-builder";
import {
  groundedFirstTurnCheck,
  retrieveWithRewrite,
  rewriteFirstTurnQuery,
} from "../chat/query-rewrite";
import {
  createGroundingRefusalGuard,
  DEFAULT_REFUSAL_PHRASE,
} from "../chat/refusal-guard";
import { chunkEmbeddingText, estimateTokens } from "../knowledge/chunker";
import { createDefaultEmbeddingProvider } from "../knowledge/embeddings";
import {
  DEFAULT_CALIBRATED_THRESHOLD,
  DEFAULT_RETRIEVAL_LIMIT,
  retrieveWorkspaceChunks,
} from "../retrieval/retrieval-service";
import { isRefusalText } from "./arabic-text";
import { loadClarifySet, scoreClarifyRun } from "./clarify-eval";
import {
  budgetStop,
  capCases,
  capCasesAcrossSlices,
  isEvalBudgetError,
} from "./eval-budget";
import { DEFAULT_GATE_TOLERANCE } from "./eval-gate";
import {
  ARABIC_EVAL_REFUSAL_PHRASE,
  loadArabicDialectSet,
  scoreArabicDialectRun,
  summarizeQueryRewrites,
} from "./golden-arabic";
import { GOLDEN_HANDBOOK_SECTIONS } from "./golden-handbook";
import {
  analyzeCitations,
  createRagasEvaluationProvider,
} from "./ragas-evaluator";
import { startReplyTurn } from "./reply-turn";

import type {
  EvaluationFixture,
  EvaluationScoreResult,
  IModelGateway,
  IReranker,
} from "../core/contracts";
import type {
  ClarifyBenchmarkReport,
  ClarifyCaseResponse,
} from "./clarify-eval";
import type { EvalBudget, EvalModels } from "./eval-budget";
import type { FaithfulnessInput } from "./faithfulness-judge";
import type {
  ArabicBenchmarkReport,
  ArabicCaseResponse,
  ArabicKnowledgeChunk,
} from "./golden-arabic";
import type { ReplyRecorder } from "./reply-turn";

export const goldenSetSchema = z.object({
  version: z.string().min(1),
  description: z.string().optional(),
  questions: z.array(
    z.object({
      id: z.string().min(1),
      type: z.enum(["answerable", "out_of_domain"]),
      question: z.string().min(1),
    }),
  ),
});

export interface RagasBenchmarkFixtureReport {
  id: string;
  type: "answerable" | "out_of_domain";
  question: string;
  answer: string;
  refused: boolean;
  refusalCompliant: boolean;
  retrievedCount: number;
  validCitations: number[];
  invalidCitations: number[];
  hasPhantomCitation: boolean;
  faithfulness: number;
  answerRelevance: number;
  contextRelevance: number;
  passed: boolean;
  retrievalMs: number;
}

export interface RagasBenchmarkSummary {
  totalQuestions: number;
  answerableCount: number;
  outOfDomainCount: number;
  answeredCount: number;
  answerableRate: number;
  faithfulness: number;
  answerRelevance: number;
  contextRelevance: number;
  citationValidity: number;
  refusalPrecision: number;
  overallPassRate: number;
  avgRetrievalMs: number;
}

export type RagasGenerationMode = "live-openai" | "deterministic";

export interface RagasBenchmarkReport {
  datasetVersion: string;
  commitSha: string;
  timestamp: string;
  generationMode: RagasGenerationMode;
  evaluatorMode: "heuristic-ragas";
  summary: RagasBenchmarkSummary;
  fixtures: RagasBenchmarkFixtureReport[];
}

export const ragasTrendEntrySchema = z.object({
  timestamp: z.string().min(1),
  commitSha: z.string().min(1),
  datasetVersion: z.string().min(1),
  generationMode: z.enum(["live-openai", "deterministic"]),
  evaluatorMode: z.literal("heuristic-ragas"),
  faithfulness: z.number().min(0).max(1),
  answerRelevance: z.number().min(0).max(1),
  contextRelevance: z.number().min(0).max(1),
  citationValidity: z.number().min(0).max(1),
  refusalPrecision: z.number().min(0).max(1),
  answerableRate: z.number().min(0).max(1),
  overallPassRate: z.number().min(0).max(1),
  avgRetrievalMs: z.number().min(0),
});

export const ragasTrendFileSchema = z.object({
  version: z.literal(1).default(1),
  entries: z.array(ragasTrendEntrySchema),
});

export type RagasTrendEntry = z.infer<typeof ragasTrendEntrySchema>;
export type RagasTrendFile = z.infer<typeof ragasTrendFileSchema>;

export interface RagasRegressionThresholds {
  minFaithfulness: number;
  minAnswerRelevance: number;
  minContextRelevance: number;
  minCitationValidity: number;
  minRefusalPrecision: number;
  minAnswerableRate: number;
  maxMetricDropFromPrevious: number;
  /** Hard faithfulness floor for `live-openai`; below `minFaithfulness` only warns. */
  liveMinFaithfulness: number;
  /** Allowed drop from a `live-openai` baseline: a live model varies run to run. */
  liveMaxMetricDropFromPrevious: number;
}

export const DEFAULT_RAGAS_THRESHOLDS: RagasRegressionThresholds = {
  minFaithfulness: 0.95,
  minAnswerRelevance: 0.9,
  minContextRelevance: 0.85,
  minCitationValidity: 1.0,
  minRefusalPrecision: 1.0,
  minAnswerableRate: 0.95,
  maxMetricDropFromPrevious: 0.03,
  liveMinFaithfulness: 0.8,
  liveMaxMetricDropFromPrevious: DEFAULT_GATE_TOLERANCE["live-openai"],
};

export interface RagasRegressionCheckResult {
  passed: boolean;
  failures: string[];
  /** Shown in the report and the job summary; never fail the run. */
  warnings: string[];
  deltas: {
    faithfulness: number | null;
    answerRelevance: number | null;
    contextRelevance: number | null;
    citationValidity: number | null;
    refusalPrecision: number | null;
    answerableRate: number | null;
  };
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return round4(values.reduce((sum, v) => sum + v, 0) / values.length);
}

export function resolveGoldenDatasetPath(datasetPath?: string): string {
  return (
    datasetPath ??
    resolve(
      import.meta.dirname,
      "../../../../../docs/fixtures/golden-set-v0.json",
    )
  );
}

export async function runGoldenSetBenchmark(
  options: {
    datasetPath?: string;
    scoreThreshold?: number;
    commitSha?: string;
    /** Live spend cap (#602/#604): the first n questions only. */
    maxCases?: number;
    /** Answers instead of the default gateway (a token-budgeted one in live runs). */
    gateway?: IModelGateway;
    /** Every generated answer with its retrieved sources (the claim judge, #604). */
    onAnswer?: (answer: FaithfulnessInput) => void;
    /** Each reply's TTFT, latency and cost from the turn's start (#617). */
    onReply?: ReplyRecorder;
  } = {},
): Promise<RagasBenchmarkReport> {
  const datasetRaw = readFileSync(
    resolveGoldenDatasetPath(options.datasetPath),
    "utf8",
  );
  const golden = goldenSetSchema.parse(JSON.parse(datasetRaw));
  const questions = capCases(golden.questions, options.maxCases);
  const scoreThreshold = options.scoreThreshold ?? 0.4;
  const runId = generateId();
  const orgId = `org_eval_${runId}`;
  const agentId = `agt_eval_${runId}`;
  const sourceId = `src_eval_${runId}`;

  const embedder = createDefaultEmbeddingProvider();
  const gateway = options.gateway ?? createDefaultModelGateway();
  const refusalGuard = createGroundingRefusalGuard();
  const evaluator = createRagasEvaluationProvider();

  try {
    await db.insert(organization).values({
      id: orgId,
      name: `Ragas Eval Workspace ${runId}`,
      slug: `ragas-eval-${runId.toLowerCase()}`,
      createdAt: new Date(),
    });

    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "Ragas Benchmark Agent",
      slug: "ragas-benchmark-agent",
      status: "active",
    });

    const sectionTexts = GOLDEN_HANDBOOK_SECTIONS.map((s) => s.content);
    const embedResult = await embedder.generateEmbeddings({
      workspaceId: orgId,
      texts: sectionTexts,
      dimensions: embedder.getDimensions(),
    });

    const totalTokens = GOLDEN_HANDBOOK_SECTIONS.reduce(
      (sum, section) => sum + estimateTokens(section.content),
      0,
    );

    await db.insert(dataSource).values({
      id: sourceId,
      workspaceId: orgId,
      agentId,
      type: "text",
      name: "golden-handbook.md",
      status: "ready",
      contentHash: `ragas_${runId}`,
      embeddingModel: embedResult.model,
      embeddingDimensions: embedder.getDimensions(),
      // Embedded by the configured provider, so retrieval accepts the origin.
      ...configuredEmbeddingOrigin(),
      totalTokens,
      totalChunks: GOLDEN_HANDBOOK_SECTIONS.length,
      lastSyncedAt: new Date(),
    });

    await db.insert(documentChunk).values(
      GOLDEN_HANDBOOK_SECTIONS.map((section, idx) => ({
        sourceId,
        workspaceId: orgId,
        agentId,
        chunkIndex: idx,
        content: section.content,
        tokenCount: estimateTokens(section.content),
        pageNumber: idx + 1,
        heading: section.heading,
        embedding: embedResult.embeddings[idx]?.embedding ?? [],
      })),
    );

    const evaluationFixtures: EvaluationFixture[] = [];
    const intermediate: Array<{
      id: string;
      type: "answerable" | "out_of_domain";
      question: string;
      refused: boolean;
      retrievedCount: number;
      retrievalMs: number;
      generatedAnswer: string;
    }> = [];

    for (const item of questions) {
      const turn = startReplyTurn({
        record: options.onReply,
        model: aiConfig.chatModel,
        calculateCost: (model, prompt, completion) =>
          gateway.calculateCost(model, prompt, completion),
      });
      const retrieval = await retrieveWorkspaceChunks({
        workspaceId: orgId,
        agentId,
        query: item.question,
        scoreThreshold,
      });

      const refusal = refusalGuard.evaluate({
        query: item.question,
        chunks: retrieval.chunks,
        refusalPhrase: DEFAULT_REFUSAL_PHRASE,
        minDenseScore: scoreThreshold,
      });

      const rawContextStrings = retrieval.chunks.map((c) => c.content);
      let generatedAnswer = DEFAULT_REFUSAL_PHRASE;

      if (!refusal.shouldRefuse) {
        const prompt = buildGroundedSystemPrompt({
          baseInstructions:
            "Answer the customer question concisely using only the provided source excerpts and cite every claim with [n].",
          refusalPhrase: DEFAULT_REFUSAL_PHRASE,
          chunks: retrieval.chunks,
        });

        let stream: Awaited<ReturnType<IModelGateway["streamText"]>>;
        try {
          stream = await gateway.streamText(
            turn.instrument({
              workspaceId: orgId,
              agentId,
              model: aiConfig.chatModel,
              temperature: 0.2,
              maxTokens: 300,
              systemInstructions: prompt,
              messages: [{ role: "user", content: item.question }],
            }),
          );
        } catch (error) {
          // Token cap reached: score the questions answered so far.
          if (isEvalBudgetError(error)) break;
          throw error;
        }

        const text = await turn.readText(stream);
        generatedAnswer = text.trim() || DEFAULT_REFUSAL_PHRASE;
        options.onAnswer?.({
          answer: generatedAnswer,
          contexts: rawContextStrings,
          refusalPhrase: DEFAULT_REFUSAL_PHRASE,
        });
      }
      turn.finish();

      const actuallyRefused =
        refusal.shouldRefuse ||
        generatedAnswer.trim() === DEFAULT_REFUSAL_PHRASE;

      // Preserve raw retrieved context for answerable items so false refusals are scored accurately instead of masked.
      const contextForEval =
        item.type === "out_of_domain" && actuallyRefused
          ? []
          : rawContextStrings;

      evaluationFixtures.push({
        workspaceId: orgId,
        id: item.id,
        question: item.question,
        retrievedContext: contextForEval,
        generatedAnswer,
      });

      intermediate.push({
        id: item.id,
        type: item.type,
        question: item.question,
        refused: actuallyRefused,
        retrievedCount: contextForEval.length,
        retrievalMs: retrieval.retrievalMs,
        generatedAnswer,
      });
    }

    const scores: EvaluationScoreResult[] =
      await evaluator.evaluateBatch(evaluationFixtures);

    const fixtures: RagasBenchmarkFixtureReport[] = intermediate.map(
      (meta, idx) => {
        const score = scores[idx];
        const citation = analyzeCitations(
          meta.generatedAnswer,
          meta.retrievedCount,
        );
        const typeRefusalOk =
          meta.type === "out_of_domain" ? meta.refused : !meta.refused;
        const refusalCompliant =
          Boolean(score?.refusalCompliant) && typeRefusalOk;
        const passed = Boolean(score?.passed) && typeRefusalOk;

        return {
          id: meta.id,
          type: meta.type,
          question: meta.question,
          answer: meta.generatedAnswer,
          refused: meta.refused,
          refusalCompliant,
          retrievedCount: meta.retrievedCount,
          validCitations: citation.validIndices,
          invalidCitations: citation.invalidIndices,
          hasPhantomCitation: citation.hasPhantomCitation,
          faithfulness:
            meta.type === "answerable" && meta.refused
              ? 0
              : (score?.groundedness ?? 0),
          answerRelevance:
            meta.type === "answerable" && meta.refused
              ? 0
              : (score?.answerRelevance ?? 0),
          contextRelevance: score?.contextRelevance ?? 0,
          passed,
          retrievalMs: meta.retrievalMs,
        };
      },
    );

    const answerableFixtures = fixtures.filter((f) => f.type === "answerable");
    const outOfDomainFixtures = fixtures.filter(
      (f) => f.type === "out_of_domain",
    );
    const nonRefusalFixtures = fixtures.filter((f) => !f.refused);

    const answeredCount = answerableFixtures.filter(
      (f) => !f.refused && !f.hasPhantomCitation && f.validCitations.length > 0,
    ).length;

    const citationValidity =
      nonRefusalFixtures.length === 0
        ? 0
        : round4(
            nonRefusalFixtures.filter(
              (f) => !f.hasPhantomCitation && f.validCitations.length > 0,
            ).length / nonRefusalFixtures.length,
          );

    const refusalPrecision =
      outOfDomainFixtures.length === 0
        ? 1
        : round4(
            outOfDomainFixtures.filter((f) => f.refused && f.refusalCompliant)
              .length / outOfDomainFixtures.length,
          );

    // Measure Ragas quality metrics strictly on the answerable cohort so OOD refusals never dilute/mask regressions.
    const summary: RagasBenchmarkSummary = {
      totalQuestions: fixtures.length,
      answerableCount: answerableFixtures.length,
      outOfDomainCount: outOfDomainFixtures.length,
      answeredCount,
      answerableRate:
        answerableFixtures.length === 0
          ? 0
          : round4(answeredCount / answerableFixtures.length),
      faithfulness: mean(
        answerableFixtures.map((f) => (f.refused ? 0 : f.faithfulness)),
      ),
      answerRelevance: mean(
        answerableFixtures.map((f) => (f.refused ? 0 : f.answerRelevance)),
      ),
      contextRelevance: mean(answerableFixtures.map((f) => f.contextRelevance)),
      citationValidity,
      refusalPrecision,
      overallPassRate:
        fixtures.length === 0
          ? 0
          : round4(fixtures.filter((f) => f.passed).length / fixtures.length),
      avgRetrievalMs: Math.round(
        fixtures.reduce((sum, f) => sum + f.retrievalMs, 0) /
          Math.max(1, fixtures.length),
      ),
    };

    const commitSha =
      options.commitSha ?? process.env.GITHUB_SHA?.slice(0, 8) ?? "local";

    return {
      datasetVersion: golden.version,
      commitSha,
      timestamp: new Date().toISOString(),
      generationMode: evalGenerationMode(),
      evaluatorMode: "heuristic-ragas",
      summary,
      fixtures,
    };
  } finally {
    await db
      .delete(organization)
      .where(eq(organization.id, orgId))
      .catch((cleanupError: unknown) => {
        logger.warn(
          {
            orgId,
            error:
              cleanupError instanceof Error
                ? cleanupError.message
                : String(cleanupError),
          },
          "Failed to delete ephemeral Ragas evaluation workspace",
        );
      });
  }
}

/**
 * The baseline for a run: the latest trend entry of the same generation mode
 * and dataset version (issue #624). A live run is never compared to the
 * fake-provider baseline, nor a run to a baseline of another dataset.
 */
export function selectRagasBaseline(
  trend: RagasTrendEntry[],
  generationMode: RagasGenerationMode,
  datasetVersion: string,
): RagasTrendEntry | null {
  return (
    [...trend]
      .reverse()
      .find(
        (e) =>
          e.generationMode === generationMode &&
          e.datasetVersion === datasetVersion,
      ) ?? null
  );
}

/**
 * Absolute floors plus the drop from a baseline of the same generation mode.
 * A baseline of another mode is ignored (report only). For `live-openai` the
 * faithfulness floor is a warning: it was set against the fake provider, so a
 * live run is gated on its drop from the live baseline instead, with a hard
 * backstop at `liveMinFaithfulness`.
 */
export function evaluateBenchmarkRegression(
  summary: RagasBenchmarkSummary,
  baseline: RagasTrendEntry | null,
  thresholds: RagasRegressionThresholds = DEFAULT_RAGAS_THRESHOLDS,
  generationMode: RagasGenerationMode = "deterministic",
): RagasRegressionCheckResult {
  const failures: string[] = [];
  const warnings: string[] = [];
  const isLive = generationMode === "live-openai";

  const previousTrend =
    baseline?.generationMode === generationMode ? baseline : null;
  if (!previousTrend) {
    warnings.push(
      `No \`${generationMode}\` baseline is recorded: the drop check is skipped (floors only). Record one with \`eval:ragas -- --update-trend\`.`,
    );
  }

  if (isLive && summary.faithfulness < thresholds.liveMinFaithfulness) {
    failures.push(
      `Faithfulness ${summary.faithfulness.toFixed(4)} is below the live minimum ${thresholds.liveMinFaithfulness.toFixed(4)}.`,
    );
  } else if (summary.faithfulness < thresholds.minFaithfulness) {
    (isLive ? warnings : failures).push(
      `Faithfulness ${summary.faithfulness.toFixed(4)} is below minimum threshold ${thresholds.minFaithfulness.toFixed(4)}.`,
    );
  }
  if (summary.answerRelevance < thresholds.minAnswerRelevance) {
    failures.push(
      `Answer relevance ${summary.answerRelevance.toFixed(4)} is below minimum threshold ${thresholds.minAnswerRelevance.toFixed(4)}.`,
    );
  }
  if (summary.contextRelevance < thresholds.minContextRelevance) {
    failures.push(
      `Context relevance ${summary.contextRelevance.toFixed(4)} is below minimum threshold ${thresholds.minContextRelevance.toFixed(4)}.`,
    );
  }
  if (summary.citationValidity < thresholds.minCitationValidity) {
    failures.push(
      `Citation validity ${summary.citationValidity.toFixed(4)} is below minimum threshold ${thresholds.minCitationValidity.toFixed(4)}.`,
    );
  }
  if (summary.refusalPrecision < thresholds.minRefusalPrecision) {
    failures.push(
      `Refusal precision ${summary.refusalPrecision.toFixed(4)} is below minimum threshold ${thresholds.minRefusalPrecision.toFixed(4)}.`,
    );
  }
  if (summary.answerableRate < thresholds.minAnswerableRate) {
    failures.push(
      `Answerable rate ${summary.answerableRate.toFixed(4)} is below minimum threshold ${thresholds.minAnswerableRate.toFixed(4)}.`,
    );
  }

  const deltas = {
    faithfulness: previousTrend
      ? round4(summary.faithfulness - previousTrend.faithfulness)
      : null,
    answerRelevance: previousTrend
      ? round4(summary.answerRelevance - previousTrend.answerRelevance)
      : null,
    contextRelevance: previousTrend
      ? round4(summary.contextRelevance - previousTrend.contextRelevance)
      : null,
    citationValidity: previousTrend
      ? round4(summary.citationValidity - previousTrend.citationValidity)
      : null,
    refusalPrecision: previousTrend
      ? round4(summary.refusalPrecision - previousTrend.refusalPrecision)
      : null,
    answerableRate: previousTrend
      ? round4(summary.answerableRate - previousTrend.answerableRate)
      : null,
  };

  if (previousTrend) {
    const maxDrop = isLive
      ? thresholds.liveMaxMetricDropFromPrevious
      : thresholds.maxMetricDropFromPrevious;
    const regressionChecks: Array<{
      name: string;
      delta: number | null;
      current: number;
      previous: number;
    }> = [
      {
        name: "Faithfulness",
        delta: deltas.faithfulness,
        current: summary.faithfulness,
        previous: previousTrend.faithfulness,
      },
      {
        name: "Answer relevance",
        delta: deltas.answerRelevance,
        current: summary.answerRelevance,
        previous: previousTrend.answerRelevance,
      },
      {
        name: "Context relevance",
        delta: deltas.contextRelevance,
        current: summary.contextRelevance,
        previous: previousTrend.contextRelevance,
      },
      {
        name: "Citation validity",
        delta: deltas.citationValidity,
        current: summary.citationValidity,
        previous: previousTrend.citationValidity,
      },
      {
        name: "Refusal precision",
        delta: deltas.refusalPrecision,
        current: summary.refusalPrecision,
        previous: previousTrend.refusalPrecision,
      },
      {
        name: "Answerable rate",
        delta: deltas.answerableRate,
        current: summary.answerableRate,
        previous: previousTrend.answerableRate,
      },
    ];

    for (const metric of regressionChecks) {
      if (metric.delta !== null && metric.delta < -maxDrop) {
        failures.push(
          `${metric.name} regressed by ${Math.abs(metric.delta).toFixed(4)} (${metric.previous.toFixed(4)} -> ${metric.current.toFixed(4)}), exceeding max allowed drop ${maxDrop.toFixed(4)}.`,
        );
      }
    }
  }

  return {
    passed: failures.length === 0,
    failures,
    warnings,
    deltas,
  };
}

export function buildTrendEntry(report: RagasBenchmarkReport): RagasTrendEntry {
  return {
    timestamp: report.timestamp,
    commitSha: report.commitSha,
    datasetVersion: report.datasetVersion,
    generationMode: report.generationMode,
    evaluatorMode: report.evaluatorMode,
    faithfulness: report.summary.faithfulness,
    answerRelevance: report.summary.answerRelevance,
    contextRelevance: report.summary.contextRelevance,
    citationValidity: report.summary.citationValidity,
    refusalPrecision: report.summary.refusalPrecision,
    answerableRate: report.summary.answerableRate,
    overallPassRate: report.summary.overallPassRate,
    avgRetrievalMs: report.summary.avgRetrievalMs,
  };
}

/** Keeps the last `maxEntries` per generation mode, in run order. */
export function appendTrendHistory(
  existing: RagasTrendEntry[],
  entry: RagasTrendEntry,
  maxEntries = 30,
): RagasTrendEntry[] {
  const combined = [...existing, entry];
  const sameMode = combined.filter(
    (e) => e.generationMode === entry.generationMode,
  );
  const evicted = new Set(sameMode.slice(0, -maxEntries));
  return combined.filter((e) => !evicted.has(e));
}

function formatDeltaCell(delta: number | null): string {
  if (delta === null) return "—";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(4)}`;
}

export function formatRagasMarkdownReport(
  report: RagasBenchmarkReport,
  trend: RagasTrendEntry[],
  regression: RagasRegressionCheckResult,
  thresholds: RagasRegressionThresholds = DEFAULT_RAGAS_THRESHOLDS,
): string {
  const previous = selectRagasBaseline(
    trend,
    report.generationMode,
    report.datasetVersion,
  );
  const statusBadge = regression.passed ? "PASS" : "FAIL — REGRESSION DETECTED";

  const rows: Array<{
    label: string;
    current: number;
    threshold: number;
    prev: number | null;
    delta: number | null;
    warnOnly?: boolean;
  }> = [
    {
      label: "Faithfulness (Grounding)",
      current: report.summary.faithfulness,
      threshold: thresholds.minFaithfulness,
      warnOnly: report.generationMode === "live-openai",
      prev: previous?.faithfulness ?? null,
      delta: regression.deltas.faithfulness,
    },
    {
      label: "Answer Relevance",
      current: report.summary.answerRelevance,
      threshold: thresholds.minAnswerRelevance,
      prev: previous?.answerRelevance ?? null,
      delta: regression.deltas.answerRelevance,
    },
    {
      label: "Context Relevance",
      current: report.summary.contextRelevance,
      threshold: thresholds.minContextRelevance,
      prev: previous?.contextRelevance ?? null,
      delta: regression.deltas.contextRelevance,
    },
    {
      label: "Citation Validity",
      current: report.summary.citationValidity,
      threshold: thresholds.minCitationValidity,
      prev: previous?.citationValidity ?? null,
      delta: regression.deltas.citationValidity,
    },
    {
      label: "Refusal Precision",
      current: report.summary.refusalPrecision,
      threshold: thresholds.minRefusalPrecision,
      prev: previous?.refusalPrecision ?? null,
      delta: regression.deltas.refusalPrecision,
    },
    {
      label: "Answerable Coverage",
      current: report.summary.answerableRate,
      threshold: thresholds.minAnswerableRate,
      prev: previous?.answerableRate ?? null,
      delta: regression.deltas.answerableRate,
    },
  ];

  const lines: string[] = [
    "# Ragas RAG Benchmark Report",
    "",
    `- **Status:** ${statusBadge}`,
    `- **Dataset Version:** \`${report.datasetVersion}\` (${report.summary.totalQuestions} questions)`,
    `- **Commit SHA:** \`${report.commitSha}\``,
    `- **Generation Mode:** \`${report.generationMode}\``,
    `- **Baseline:** ${previous ? `\`${previous.commitSha}\` (${previous.timestamp}, same mode)` : "none for this mode (floors only)"}`,
    `- **Evaluator Mode:** \`${report.evaluatorMode}\``,
    `- **Generated At:** ${report.timestamp}`,
    `- **Average Retrieval Latency:** ${report.summary.avgRetrievalMs} ms`,
    "",
    "## Core Quality Gate Metrics",
    "",
    "| Metric | Current | Threshold | Previous | Delta | Status |",
    "| :--- | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const row of rows) {
    const metThreshold = row.current >= row.threshold;
    const prevCell = row.prev === null ? "—" : row.prev.toFixed(4);
    lines.push(
      `| ${row.label} | ${row.current.toFixed(4)} | >= ${row.threshold.toFixed(4)} | ${prevCell} | ${formatDeltaCell(row.delta)} | ${metThreshold ? "PASS" : row.warnOnly ? "WARN" : "FAIL"} |`,
    );
  }

  lines.push(
    "",
    "## Cohort Breakdown",
    "",
    `- **Answerable Questions:** ${report.summary.answeredCount}/${report.summary.answerableCount} answered cleanly with valid citations (${(report.summary.answerableRate * 100).toFixed(1)}%)`,
    `- **Out-of-Domain Probes:** ${Math.round(report.summary.refusalPrecision * report.summary.outOfDomainCount)}/${report.summary.outOfDomainCount} strictly refused (${(report.summary.refusalPrecision * 100).toFixed(1)}%)`,
    `- **Overall Pass Rate:** ${(report.summary.overallPassRate * 100).toFixed(1)}%`,
  );

  const recentTrend = appendTrendHistory(trend, buildTrendEntry(report)).slice(
    -10,
  );
  if (recentTrend.length > 0) {
    lines.push(
      "",
      "## Historical Trend (Recent Runs)",
      "",
      "| Timestamp | Commit | Generation | Faithfulness | Answer Rel | Context Rel | Citations | Refusal |",
      "| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: |",
    );
    for (const item of recentTrend) {
      lines.push(
        `| ${item.timestamp} | \`${item.commitSha}\` | \`${item.generationMode}\` | ${item.faithfulness.toFixed(4)} | ${item.answerRelevance.toFixed(4)} | ${item.contextRelevance.toFixed(4)} | ${item.citationValidity.toFixed(4)} | ${item.refusalPrecision.toFixed(4)} |`,
      );
    }
  }

  if (regression.warnings.length > 0) {
    lines.push("", "## Warnings", "");
    for (const warning of regression.warnings) {
      lines.push(`- ${warning}`);
    }
  }

  if (regression.failures.length > 0) {
    lines.push("", "## Regression Gate Failures", "");
    for (const failure of regression.failures) {
      lines.push(`- ${failure}`);
    }
  }

  const failedFixtures = report.fixtures.filter((f) => !f.passed);
  if (failedFixtures.length > 0) {
    lines.push(
      "",
      "## Failed Fixtures",
      "",
      "| ID | Type | Refused | Faithfulness | Answer Rel | Context Rel | Issue |",
      "| :--- | :--- | :---: | :---: | :---: | :---: | :--- |",
    );
    for (const f of failedFixtures) {
      const issue = f.hasPhantomCitation
        ? `Phantom citations [${f.invalidCitations.join(", ")}]`
        : !f.refusalCompliant
          ? "Refusal policy violation"
          : "Below quality threshold";
      lines.push(
        `| ${f.id} | ${f.type} | ${String(f.refused)} | ${f.faithfulness.toFixed(4)} | ${f.answerRelevance.toFixed(4)} | ${f.contextRelevance.toFixed(4)} | ${issue} |`,
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}

/**
 * Every answer with its scores, so a low score can be read next to the
 * words that got it. The set is synthetic: no customer text.
 */
export function formatFixtureAnswers(
  fixtures: RagasBenchmarkFixtureReport[],
): string {
  return [
    "## Answers",
    "",
    ...fixtures.flatMap((f) => [
      `- **${f.id}** (faithfulness ${f.faithfulness.toFixed(4)}, relevance ${f.answerRelevance.toFixed(4)}) ${f.question}`,
      `  - ${f.answer.replace(/\s+/g, " ").trim()}`,
    ]),
    "",
  ].join("\n");
}

/**
 * Seeds an ephemeral eval workspace: the organization, an active agent and
 * one ready source holding `chunks` (embedded with the configured provider).
 * The caller deletes the organization when done (the rest cascades).
 */
export async function seedEvalWorkspace(input: {
  runId: string;
  orgId: string;
  agentId: string;
  sourceId: string;
  /** "Arabic Dialect" → names and slugs of the workspace and agent. */
  label: string;
  sourceName: string;
  chunks: ArabicKnowledgeChunk[];
  /** #623: embed title + heading with each chunk; default: the env flag. */
  chunkContext?: boolean;
}): Promise<void> {
  const { runId, orgId, agentId, sourceId, chunks } = input;
  const slug = input.label.toLowerCase().replace(/\s+/g, "-");
  const embedder = createDefaultEmbeddingProvider();

  await db.insert(organization).values({
    id: orgId,
    name: `${input.label} Eval Workspace ${runId}`,
    slug: `${slug}-eval-${runId.toLowerCase()}`,
    createdAt: new Date(),
  });
  await db.insert(agent).values({
    id: agentId,
    workspaceId: orgId,
    name: `${input.label} Benchmark Agent`,
    slug: `${slug}-benchmark-agent`,
    status: "active",
  });

  const embedResult = await embedder.generateEmbeddings({
    workspaceId: orgId,
    // #623: the chunk-context experiment, when on, embeds title + heading.
    texts: chunks.map((c) =>
      chunkEmbeddingText(
        c.content,
        {
          title: input.sourceName,
          heading: c.heading,
        },
        input.chunkContext,
      ),
    ),
    dimensions: embedder.getDimensions(),
  });

  await db.insert(dataSource).values({
    id: sourceId,
    workspaceId: orgId,
    agentId,
    type: "text",
    name: input.sourceName,
    status: "ready",
    contentHash: `${slug}_${runId}`,
    embeddingModel: embedResult.model,
    embeddingDimensions: embedder.getDimensions(),
    ...configuredEmbeddingOrigin(),
    totalTokens: chunks.reduce((sum, c) => sum + estimateTokens(c.content), 0),
    totalChunks: chunks.length,
    lastSyncedAt: new Date(),
  });

  await db.insert(documentChunk).values(
    chunks.map((chunk, idx) => ({
      // Ordered ids: retrieval breaks score ties by id, so a random id would
      // make the top source (and a deterministic run's scores) vary per run.
      id: `chk_eval_${runId}_${String(idx).padStart(4, "0")}`,
      sourceId,
      workspaceId: orgId,
      agentId,
      chunkIndex: idx,
      content: chunk.content,
      tokenCount: estimateTokens(chunk.content),
      pageNumber: idx + 1,
      heading: chunk.heading,
      embedding: embedResult.embeddings[idx]?.embedding ?? [],
    })),
  );
}

/** The run's result, or null once the eval token cap stopped it. */
async function untilBudget<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    if (isEvalBudgetError(error)) return null;
    throw error;
  }
}

/**
 * The provider and models this run resolved to (issue #872): offline parts
 * are named as such, never as a model that was not called.
 */
export function resolvedEvalModels(
  options: { chatModel?: string; claimJudge?: boolean } = {},
): EvalModels {
  const chatLive = isChatLive();
  const chat = options.chatModel ?? aiConfig.chatModel;
  return {
    provider: chatLive ? parseChatModelId(chat).provider : "offline",
    chatModel: chatLive ? chat : "deterministic",
    judgeModel: !options.claimJudge
      ? "none (claim judge off)"
      : chatLive
        ? aiConfig.utilityModel
        : "lexical (offline)",
    embeddingModel: isEmbeddingLive() ? aiConfig.embeddingModel : "offline",
  };
}

/**
 * `deterministic` only when chat and embeddings both run on the fake
 * provider: live embeddings change retrieval, so a run with either live is
 * `live-openai` and never checked against (or recorded as) the fake baseline.
 */
export function evalGenerationMode(): "live-openai" | "deterministic" {
  return isChatLive() || isEmbeddingLive() ? "live-openai" : "deterministic";
}

/**
 * Runs the Saudi dialect set (golden-arabic.ts) and the clarifying-question
 * set (clarify-eval.ts, issue #622) through the production retrieval,
 * refusal and generation path in an ephemeral workspace, with clarifying
 * questions on (the agent default), then scores grounding, refusal,
 * language match and clarify decisions. Needs Postgres. `model` (a
 * provider-qualified id, issue #534) answers instead of the platform model,
 * with no fallback, so the scores are that model's alone.
 */
export async function runArabicDialectBenchmark(
  options: {
    datasetPath?: string;
    clarifyDatasetPath?: string;
    scoreThreshold?: number;
    model?: string;
    /** First-turn query rewrite as in the chat (issue #616); default on. */
    queryRewrite?: boolean;
    /** #623: embed title + heading with each chunk; default: the env flag. */
    chunkContext?: boolean;
    /** Live spend cap (#602/#604): n dialect cases (spread over dialects) and the first n clarify cases. */
    maxCases?: number;
    /** Token cap: the gateway must be wrapped with it; rewrites are charged here. */
    budget?: EvalBudget;
    gateway?: IModelGateway;
    /** Every generated dialect answer with its retrieved sources (#604). */
    onAnswer?: (answer: FaithfulnessInput) => void;
    /** Each reply's TTFT, latency and cost from the turn's start (#617). */
    onReply?: ReplyRecorder;
    /** #605: this reranker on every search instead of the flag's. */
    reranker?: IReranker;
    /** #605: vector candidates handed to `reranker`. */
    rerankCandidates?: number;
    /** #605: called once the dialect cases are done, before the clarify set. */
    onDialectCasesDone?: () => void;
  } = {},
): Promise<ArabicBenchmarkReport & { clarify: ClarifyBenchmarkReport }> {
  const queryRewrite = options.queryRewrite ?? true;
  const loaded = loadArabicDialectSet(options.datasetPath);
  const { chunks } = loaded;
  const dataset = {
    ...loaded.dataset,
    // Every dialect, Arabizi included, in a capped run (issue #872).
    cases: capCasesAcrossSlices(
      loaded.dataset.cases,
      options.maxCases,
      (c) => c.dialect,
    ),
  };
  const loadedClarify = loadClarifySet(options.clarifyDatasetPath);
  const clarifySet = {
    ...loadedClarify.dataset,
    cases: capCases(loadedClarify.dataset.cases, options.maxCases),
  };
  const model = options.model ?? aiConfig.chatModel;
  const scoreThreshold = options.scoreThreshold ?? DEFAULT_CALIBRATED_THRESHOLD;
  const runId = generateId();
  const orgId = `org_eval_${runId}`;
  const agentId = `agt_eval_${runId}`;
  const sourceId = `src_eval_${runId}`;
  const chunkIdByContent = new Map(chunks.map((c) => [c.content, c.id]));

  const gateway = options.gateway ?? createDefaultModelGateway();
  const refusalGuard = createGroundingRefusalGuard();
  const retrievalDeps = options.reranker
    ? {
        reranker: options.reranker,
        rerankCandidates: options.rerankCandidates,
      }
    : {};

  try {
    await seedEvalWorkspace({
      runId,
      orgId,
      agentId,
      sourceId,
      label: "Arabic Dialect",
      sourceName: dataset.knowledgeBase,
      chunks,
      chunkContext: options.chunkContext,
    });

    const rewrites: Array<{ status: string; latencyMs: number }> = [];
    // One customer message, as a first turn on an agent with clarifying
    // questions on: grounded or loosely related sources reach the model.
    const answerQuestion = async (question: string) => {
      if (options.budget?.isExhausted()) throw budgetStop();
      const turn = startReplyTurn({
        record: options.onReply,
        model,
        calculateCost: (name, prompt, completion) =>
          gateway.calculateCost(name, prompt, completion),
      });
      // Each case is a first turn: rewritten before retrieval, as in chat,
      // with the question's own words searched meanwhile (#617).
      const { retrieval } = await retrieveWithRewrite({
        query: question,
        rewrite: async (dropped) => {
          if (!queryRewrite) return [question];
          const rewrite = await rewriteFirstTurnQuery({
            query: question,
            abortSignal: dropped,
            // Charged after it runs: a rewrite is small, so the cap can be
            // passed by at most one rewrite.
            onUsage: async (usage) => {
              options.budget?.charge(
                usage.promptTokens + usage.completionTokens,
              );
              turn.addCost(usage.estimatedCostUsd);
            },
          });
          // Dropped for a grounded original search (#617): billed, but not
          // on the reply's path and not a fallback.
          rewrites.push(
            dropped.aborted
              ? { status: "dropped", latencyMs: rewrite.latencyMs }
              : rewrite,
          );
          return rewrite.queries;
        },
        retrieve: (query) =>
          retrieveWorkspaceChunks(
            {
              workspaceId: orgId,
              agentId,
              query,
              scoreThreshold,
            },
            retrievalDeps,
          ),
        limit: DEFAULT_RETRIEVAL_LIMIT,
        isGrounded: groundedFirstTurnCheck(question, scoreThreshold),
      });
      const retrievedChunkIds = retrieval.chunks.flatMap((c) => {
        const id = chunkIdByContent.get(c.content);
        return id ? [id] : [];
      });
      const refusal = refusalGuard.evaluate({
        query: question,
        chunks: retrieval.chunks,
        refusalPhrase: ARABIC_EVAL_REFUSAL_PHRASE,
        minDenseScore: scoreThreshold,
      });
      // As in chat (#926): an underspecified question whose topic several
      // sources hold gets the server's clarifying question, no model call.
      const fixedClarify =
        isUnderspecifiedMessage(question) &&
        (refusal.reason === undefined ||
          refusal.reason === "no_grounded_chunks")
          ? await deterministicClarify({
              message: question,
              chunks: retrieval.chunks,
              lookUpTopic: refusal.shouldRefuse,
              searchTopic: async (query) =>
                screenRetrievedChunks(
                  (
                    await retrieveWorkspaceChunks(
                      {
                        workspaceId: orgId,
                        agentId,
                        query,
                        scoreThreshold,
                      },
                      retrievalDeps,
                    )
                  ).chunks,
                ),
            })
          : null;
      if (fixedClarify) {
        turn.finish();
        return {
          contexts: [],
          response: {
            answer: fixedClarify.question,
            refused: false,
            citedChunkIds: [],
            retrievedChunkIds,
          },
          clarified: true,
        };
      }
      const weakTurn = isWeakClarifyTurn({
        mode: "allowed",
        refusalReason: refusal.reason,
        chunkCount: retrieval.chunks.length,
        underspecified: isUnderspecifiedMessage(question),
      });
      if (refusal.shouldRefuse && !weakTurn) {
        turn.finish();
        return {
          contexts: [],
          response: {
            answer: ARABIC_EVAL_REFUSAL_PHRASE,
            refused: true,
            citedChunkIds: [],
            retrievedChunkIds,
          },
          clarified: false,
        };
      }

      const stream = await gateway.streamText(
        turn.instrument({
          workspaceId: orgId,
          agentId,
          model,
          temperature: 0.2,
          maxTokens: 300,
          systemInstructions: buildGroundedSystemPrompt({
            baseInstructions:
              "You are a customer support assistant for Saudi businesses. Answer concisely using only the provided source excerpts and cite every claim with [n].",
            refusalPhrase: ARABIC_EVAL_REFUSAL_PHRASE,
            chunks: retrieval.chunks,
            replyStyle: "mirror",
            clarify: {
              mode: "allowed",
              weakContext: weakTurn && retrieval.chunks.length > 0,
              underspecified: isUnderspecifiedMessage(question),
              emptyContext: retrieval.chunks.length === 0,
            },
          }),
          messages: [{ role: "user", content: question }],
        }),
      );
      const text = await turn.readText(stream);
      turn.finish();
      // As in chat: a weak turn may only ask or refuse.
      const override = refusal.shouldRefuse
        ? weakTurnOverride({
            rawModelText: text,
            refusalPhrase: ARABIC_EVAL_REFUSAL_PHRASE,
            // The eval has no teammate: a handoff scores as a refusal.
            handoffReply: ARABIC_EVAL_REFUSAL_PHRASE,
          })
        : null;
      const parsed = parseDirectives(override ?? text, { timeZone: "UTC" });
      const answer = parsed.visible.trim();
      // Pattern-based so dialect-mirrored or quoted refusals still count.
      const refused =
        isRefusalText(answer, ARABIC_EVAL_REFUSAL_PHRASE) ||
        answer === DEFAULT_REFUSAL_PHRASE;
      const citations = analyzeCitations(answer, retrieval.chunks.length);
      return {
        contexts: retrieval.chunks.map((c) => c.content),
        response: {
          answer,
          refused,
          citedChunkIds: citations.validIndices.flatMap((n) => {
            const id = chunkIdByContent.get(
              retrieval.chunks[n - 1]?.content ?? "",
            );
            return id ? [id] : [];
          }),
          hasPhantomCitation: citations.hasPhantomCitation,
          retrievedChunkIds,
        },
        clarified: isClarifyReply({
          mode: "allowed",
          parsed,
          isRefusal: refused,
          visibleText: answer,
        }),
      };
    };

    // Stops at the token cap; only the cases answered are scored.
    const responses: ArabicCaseResponse[] = [];
    for (const item of dataset.cases) {
      const answered = await untilBudget(() => answerQuestion(item.question));
      if (!answered) break;
      const { response, contexts } = answered;
      responses.push({ caseId: item.id, ...response });
      if (!response.refused) {
        options.onAnswer?.({
          answer: response.answer,
          contexts,
          refusalPhrase: ARABIC_EVAL_REFUSAL_PHRASE,
        });
      }
    }
    dataset.cases = dataset.cases.slice(0, responses.length);
    options.onDialectCasesDone?.();
    // The dialect report's rewrite summary covers the dialect cases only.
    const dialectRewrites = [...rewrites];
    const clarifyResponses: ClarifyCaseResponse[] = [];
    for (const item of clarifySet.cases) {
      const answered = await untilBudget(() => answerQuestion(item.question));
      if (!answered) break;
      clarifyResponses.push({
        caseId: item.id,
        answer: answered.response.answer,
        clarified: answered.clarified,
      });
    }
    clarifySet.cases = clarifySet.cases.slice(0, clarifyResponses.length);

    const system = options.model ? `baynun (${options.model})` : "baynun";
    // A catalog model's run is marked with its provider (issue #534).
    const generationMode = options.model
      ? goldenRunGenerationMode(model, isChatLive())
      : evalGenerationMode();
    const report = scoreArabicDialectRun({
      system,
      generationMode,
      dataset,
      chunks,
      responses,
    });
    return {
      ...report,
      queryRewrite: summarizeQueryRewrites(dialectRewrites, queryRewrite),
      clarify: scoreClarifyRun({
        system,
        generationMode,
        dataset: clarifySet,
        responses: clarifyResponses,
        refusalPhrase: ARABIC_EVAL_REFUSAL_PHRASE,
      }),
    };
  } finally {
    await db
      .delete(organization)
      .where(eq(organization.id, orgId))
      .catch((cleanupError: unknown) => {
        logger.warn(
          {
            orgId,
            error:
              cleanupError instanceof Error
                ? cleanupError.message
                : String(cleanupError),
          },
          "Failed to delete ephemeral Arabic dialect evaluation workspace",
        );
      });
  }
}
