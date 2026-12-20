import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as z from "zod";

import { and, eq } from "@workspace/db";
import {
  agent,
  agentVersion,
  EVAL_DIALECTS,
  EVAL_EXPECTED_OUTCOMES,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";
import { generateId } from "@workspace/shared/utils";

import { aiConfig, isChatLive, resolveLanguageModel } from "../ai/provider";
import {
  buildAnalysisPrompt,
  extractConversationAnalysis,
} from "../analysis/extract";
import { createDefaultModelGateway } from "../chat/model-gateway";
import { PROMPT_MEMORY_LIMIT } from "../contacts/memory";
import { evalGenerationMode, seedEvalWorkspace } from "./benchmark-runner";
import { budgetStop, isEvalBudgetError, reserveEstimate } from "./eval-budget";
import { arabicKnowledgeBaseSchema } from "./golden-arabic";
import { createScriptedCustomerSimulator } from "./scenario-play";
import { createAgentResponder } from "./scenario-runner";
import {
  playMultiSessionScenario,
  scoreMultiSession,
  summarizeMultiSession,
} from "./scenario-sessions";

import type { ContactReflection, TranscriptLine } from "../analysis/extract";
import type { IModelGateway } from "../core/contracts";
import type { EvalBudget } from "./eval-budget";
import type { ArabicKnowledgeChunk } from "./golden-arabic";
import type { ReplyRecorder } from "./reply-metrics";
import type {
  MultiSessionScore,
  MultiSessionSummary,
} from "./scenario-sessions";
import type { EvalTranscriptTurn } from "@workspace/db/schema";
import type { LanguageModel } from "ai";

/**
 * The multi-session suite (issue #601): returning contacts over the
 * golden-set-ar-v1 knowledge base, played against the chat pipeline
 * (scenario-runner.ts) in an ephemeral workspace by the scripted customer.
 * Offline (tests, CI) it runs on the fake provider. Needs Postgres.
 */

const factsSchema = z.array(z.string().min(1)).optional();

export const multiSessionSuiteSchema = z.object({
  version: z.string().min(1),
  description: z.string().optional(),
  knowledgeBase: z.string().min(1),
  agent: z.object({
    systemPrompt: z.string().min(1),
    refusalPhrase: z.string().min(1),
  }),
  scenarios: z
    .array(
      z.object({
        id: z.string().min(1),
        persona: z.string().min(1),
        dialect: z.enum(EVAL_DIALECTS),
        sessions: z
          .array(
            z.object({
              goal: z.string().min(1),
              expectedOutcome: z.enum(EVAL_EXPECTED_OUTCOMES),
              expectedAnswer: z.string().min(1).optional(),
              maxTurns: z.number().int().min(1).max(10).optional(),
              remember: factsSchema,
              recall: factsSchema,
              objection: z
                .object({
                  message: z.string().min(1),
                  cues: z.array(z.string().min(1)).min(1),
                  evidence: z.string().min(1).optional(),
                })
                .optional(),
            }),
          )
          .min(2),
      }),
    )
    .min(1),
});

export type MultiSessionSuite = z.infer<typeof multiSessionSuiteSchema>;

export interface MultiSessionReport {
  suiteVersion: string;
  generationMode: ReturnType<typeof evalGenerationMode>;
  /** Contact memory (issue #603) was on: reflected and read back. */
  memory: boolean;
  /**
   * Reflections tried and stored (memory on). A failed or empty one stores
   * nothing, so few stored means "on" measured little more than "off".
   */
  reflections: { attempted: number; stored: number };
  scores: MultiSessionScore[];
  summary: MultiSessionSummary;
}

const SUITE_PATH = resolve(
  import.meta.dirname,
  "../../../../../docs/fixtures/eval-multi-session-v1.json",
);

/** Loads the suite and its knowledge base; throws on duplicate ids. */
export function loadMultiSessionSuite(suitePath: string = SUITE_PATH): {
  suite: MultiSessionSuite;
  chunks: ArabicKnowledgeChunk[];
} {
  const suite = multiSessionSuiteSchema.parse(
    JSON.parse(readFileSync(suitePath, "utf8")),
  );
  const ids = new Set<string>();
  for (const scenario of suite.scenarios) {
    if (ids.has(scenario.id)) {
      throw new Error(`Duplicate scenario id ${scenario.id}`);
    }
    ids.add(scenario.id);
  }
  const { chunks } = arabicKnowledgeBaseSchema.parse(
    JSON.parse(
      readFileSync(resolve(suitePath, "..", suite.knowledgeBase), "utf8"),
    ),
  );
  return { suite, chunks };
}

/** Upper bound reserved for one reflection's output (no cap is set on it). */
const REFLECTION_OUTPUT_TOKENS = 1024;

/**
 * Contact memory in the eval (issue #603): the worker's analysis call, with
 * the reflection, on one played session. Charged to the live token cap.
 */
export function createEvalReflector(
  model: LanguageModel,
  budget?: EvalBudget,
): (transcript: EvalTranscriptTurn[]) => Promise<ContactReflection | null> {
  return async (transcript) => {
    if (budget?.isExhausted()) throw budgetStop();
    const lines: TranscriptLine[] = transcript.map((turn) => ({
      role: turn.role === "customer" ? "visitor" : "agent",
      content: turn.content,
      refused: turn.refused,
    }));
    const request: Parameters<typeof buildAnalysisPrompt>[0] = {
      language: "ar",
      fields: [],
      transcript: lines,
      reflect: true,
    };
    const { system, prompt } = buildAnalysisPrompt(request);
    const reserved =
      reserveEstimate([system, prompt]) + REFLECTION_OUTPUT_TOKENS;
    if (budget && !budget.tryReserve(reserved)) throw budgetStop();
    const result = await extractConversationAnalysis({
      model,
      ...request,
      maxOutputTokens: REFLECTION_OUTPUT_TOKENS,
    });
    const used = result.usage.promptTokens + result.usage.completionTokens;
    if (budget && used > reserved) budget.charge(used - reserved);
    // As the worker: a failed analysis stores no memory.
    if (!result.ok) {
      logger.warn({ status: result.status }, "Eval reflection failed");
      return null;
    }
    return result.analysis.reflection ?? null;
  };
}

/**
 * Plays every returning contact once and scores them. `memory` turns
 * contact memory on (default off, the #601 baseline); a live run reflects
 * with the utility model unless `reflectionModel` is given. `maxCases` and
 * `budget` are the live spend caps: a run stopped on the token cap scores
 * the contacts it finished.
 */
export async function runMultiSessionSuite(
  options: {
    suitePath?: string;
    gateway?: IModelGateway;
    now?: Date;
    memory?: boolean;
    reflectionModel?: LanguageModel;
    maxCases?: number;
    budget?: EvalBudget;
    /** Each of the agent's replies, measured from the turn's start (#617). */
    onReply?: ReplyRecorder;
  } = {},
): Promise<MultiSessionReport> {
  const { suite, chunks } = loadMultiSessionSuite(options.suitePath);
  const memory = options.memory === true;
  // Offline (tests, CI) a reflection model must be given: the default is a
  // real provider, so it is used only when chat is live.
  if (memory && !options.reflectionModel && !isChatLive()) {
    throw new Error(
      "Contact memory offline needs a reflectionModel (no live provider)",
    );
  }
  const reflections = { attempted: 0, stored: 0 };
  const reflector = memory
    ? createEvalReflector(
        options.reflectionModel ?? resolveLanguageModel(aiConfig.utilityModel),
        options.budget,
      )
    : undefined;
  // The current contact's notes, one per reflected session (memory on).
  let notes: (ContactReflection | null)[] = [];
  const reflect = reflector
    ? async (transcript: EvalTranscriptTurn[]) => {
        reflections.attempted += 1;
        const reflection = await reflector(transcript);
        if (reflection) reflections.stored += 1;
        notes.push(reflection);
        return reflection;
      }
    : undefined;
  const runId = generateId();
  const orgId = `org_eval_${runId}`;
  const agentId = `agt_eval_${runId}`;

  try {
    await seedEvalWorkspace({
      runId,
      orgId,
      agentId,
      sourceId: `src_eval_${runId}`,
      label: "Multi Session",
      sourceName: suite.knowledgeBase,
      chunks,
    });
    const [version] = await db
      .insert(agentVersion)
      .values({
        agentId,
        versionNumber: 1,
        systemPrompt: suite.agent.systemPrompt,
        refusalPhrase: suite.agent.refusalPhrase,
      })
      .returning();
    const [agentRow] = await db
      .select()
      .from(agent)
      .where(and(eq(agent.id, agentId), eq(agent.workspaceId, orgId)))
      .limit(1);
    if (!version || !agentRow) {
      throw new Error("Creating the suite's agent version failed");
    }
    // Offline usage costs nothing and is not recorded.
    const respond = await createAgentResponder({
      workspaceId: orgId,
      agent: agentRow,
      version,
      gateway: options.gateway ?? createDefaultModelGateway(),
      recordUsage: async () => {},
      budget: options.budget,
      now: options.now,
      onReply: options.onReply,
    });
    const simulator = createScriptedCustomerSimulator();
    const scores: MultiSessionScore[] = [];
    for (const scenario of suite.scenarios.slice(0, options.maxCases)) {
      let played: EvalTranscriptTurn[][];
      notes = [];
      try {
        played = await playMultiSessionScenario({
          scenario,
          simulator,
          // As the chat: only the newest reflections reach the prompt.
          respond: (turn) => {
            // As the scenario runner: no paid rewrite once the cap is hit.
            if (options.budget?.isExhausted()) throw budgetStop();
            return respond({
              ...turn,
              contactMemory: turn.contactMemory?.slice(0, PROMPT_MEMORY_LIMIT),
            });
          },
          reflect,
        });
      } catch (error) {
        if (!isEvalBudgetError(error)) throw error;
        break;
      }
      scores.push(
        scoreMultiSession(scenario, played, memory ? notes : undefined),
      );
    }
    return {
      suiteVersion: suite.version,
      generationMode: evalGenerationMode(),
      memory,
      reflections,
      scores,
      summary: summarizeMultiSession(scores),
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
          "Failed to delete ephemeral multi-session suite workspace",
        );
      });
  }
}

function objectionCell(score: MultiSessionScore): string {
  return (
    score.objections
      .map((o) =>
        o.raised
          ? `${Number(o.recognised)}/${Number(o.answered)}/${Number(o.evidenced)}`
          : "not raised",
      )
      .join(", ") || "-"
  );
}

/** Markdown table of a multi-session run. */
export function formatMultiSessionTable(report: MultiSessionReport): string {
  const { summary } = report;

  return [
    `# Multi-session suite: ${report.suiteVersion}`,
    "",
    `- **Generation mode:** \`${report.generationMode}\``,
    `- **Contact memory:** ${
      report.memory
        ? `on (reflections stored: ${report.reflections.stored} of ${report.reflections.attempted})`
        : "off"
    }`,
    `- **Repetition rate (lower is better):** ${summary.repetitionRate}`,
    `- **Memory recall:** ${summary.recallRate}`,
    ...(report.memory
      ? [
          `- **Recall facts kept by the reflections:** ${report.scores.reduce((n, s) => n + (s.recallInMemory ?? 0), 0)} of ${report.scores.reduce((n, s) => n + s.recallExpected, 0)}`,
        ]
      : []),
    `- **Objections (${summary.objectionsRaised} raised of ${summary.objections}):** recognised ${summary.objectionRecognisedRate}, answered ${summary.objectionAnsweredRate}, evidenced ${summary.objectionEvidencedRate}`,
    "",
    "| Contact | Sessions | Repeated turns | Recall | Objection (recognised/answered/evidenced) |",
    "| :--- | :---: | :---: | :---: | :---: |",
    ...report.scores.map(
      (s) =>
        `| ${s.id} | ${s.sessions} | ${s.repeatedTurns} of ${s.laterAgentTurns} | ${s.recalled} of ${s.recallExpected} | ${objectionCell(s)} |`,
    ),
    "",
  ].join("\n");
}
