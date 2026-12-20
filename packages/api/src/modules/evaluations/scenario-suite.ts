import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as z from "zod";

import { eq } from "@workspace/db";
import {
  agentEvalRun,
  agentEvalScenario,
  agentVersion,
  EVAL_DIALECTS,
  EVAL_EXPECTED_OUTCOMES,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";
import { generateId } from "@workspace/shared/utils";

import { evalGenerationMode, seedEvalWorkspace } from "./benchmark-runner";
import { budgetStop, capCases, isEvalBudgetError } from "./eval-budget";
import { arabicKnowledgeBaseSchema } from "./golden-arabic";
import { createScriptedCustomerSimulator } from "./scenario-play";
import { executeEvalRun } from "./scenario-runner";
import { scoreConsistency, scorePolicyAdherence } from "./scenario-scoring";

import type { IModelGateway } from "../core/contracts";
import type { EvalBudget } from "./eval-budget";
import type { ScenarioSuiteReport } from "./eval-gate";
import type { ArabicKnowledgeChunk } from "./golden-arabic";
import type { ReplyRecorder } from "./reply-turn";
import type { ConsistencySummary } from "./scenario-scoring";

/**
 * The scenario eval suite (issue #614): fixed simulated-customer scenarios
 * over the golden-set-ar-v1 knowledge base, played by the same runner as an
 * owner's run (scenario-runner.ts) in an ephemeral workspace. The customer
 * is always scripted, so offline (tests, CI) the run is deterministic.
 * Needs Postgres.
 */

export const scenarioSuiteSchema = z.object({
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
        goal: z.string().min(1),
        expectedOutcome: z.enum(EVAL_EXPECTED_OUTCOMES),
        expectedAnswer: z.string().min(1).optional(),
      }),
    )
    .min(1),
});

export type ScenarioSuite = z.infer<typeof scenarioSuiteSchema>;

const SUITE_PATH = resolve(
  import.meta.dirname,
  "../../../../../docs/fixtures/eval-gate-scenarios-v1.json",
);

/** Loads the suite and its knowledge base; throws on duplicate ids. */
export function loadScenarioSuite(suitePath: string = SUITE_PATH): {
  suite: ScenarioSuite;
  chunks: ArabicKnowledgeChunk[];
} {
  const suite = scenarioSuiteSchema.parse(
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

/** Longest turn text logged for a failed scenario. */
const MAX_LOGGED_TURN_CHARS = 300;

/** Plays the suite once and returns each scenario's score. */
export async function runScenarioSuite(
  options: {
    suitePath?: string;
    gateway?: IModelGateway;
    /** Live spend cap (#602): the first n scenarios only. */
    maxCases?: number;
    /** Token cap; a run it cut short throws (never scored as failures). */
    budget?: EvalBudget;
    /** Each of the agent's replies, measured from the turn's start (#617). */
    onReply?: ReplyRecorder;
  } = {},
): Promise<ScenarioSuiteReport> {
  const loaded = loadScenarioSuite(options.suitePath);
  const { chunks } = loaded;
  const suite = {
    ...loaded.suite,
    scenarios: capCases(loaded.suite.scenarios, options.maxCases),
  };
  const runId = generateId();
  const orgId = `org_eval_${runId}`;
  const agentId = `agt_eval_${runId}`;

  try {
    await seedEvalWorkspace({
      runId,
      orgId,
      agentId,
      sourceId: `src_eval_${runId}`,
      label: "Scenario Suite",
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
      .returning({ id: agentVersion.id });
    if (!version) throw new Error("Creating the suite's agent version failed");
    // One by one: the runner plays scenarios in creation order.
    for (const scenario of suite.scenarios) {
      await db.insert(agentEvalScenario).values({
        workspaceId: orgId,
        agentId,
        name: scenario.id,
        persona: scenario.persona,
        dialect: scenario.dialect,
        goal: scenario.goal,
        expectedOutcome: scenario.expectedOutcome,
        expectedAnswer: scenario.expectedAnswer ?? null,
      });
    }
    const [run] = await db
      .insert(agentEvalRun)
      .values({
        workspaceId: orgId,
        agentId,
        versionId: version.id,
        // Scripted customer: only the agent side reaches the model.
        simulator: "fake",
      })
      .returning({ id: agentEvalRun.id });
    if (!run) throw new Error("Creating the suite's run failed");

    await executeEvalRun({
      runId: run.id,
      gateway: options.gateway,
      simulator: createScriptedCustomerSimulator(),
      budget: options.budget,
      onReply: options.onReply,
    });
    // Scenarios the cap stopped read as failed: the run is not a result.
    if (options.budget?.isExhausted()) throw budgetStop();

    const [finished] = await db
      .select({ status: agentEvalRun.status, results: agentEvalRun.results })
      .from(agentEvalRun)
      .where(eq(agentEvalRun.id, run.id))
      .limit(1);
    // Only a finished run with every scenario scored is a result: an
    // errored or cut-off run must never pass (or be recorded as) a baseline.
    if (
      !finished ||
      (finished.status !== "passed" && finished.status !== "failed") ||
      finished.results.length !== suite.scenarios.length
    ) {
      throw new Error(
        `The scenario suite run did not finish (${finished?.status ?? "missing"})`,
      );
    }
    // Evidence for a failed scenario (live runs keep no transcript): what
    // each side said and how each agent turn scored.
    for (const result of finished.results) {
      if (result.passed) continue;
      logger.warn(
        {
          scenario: result.name,
          goalReached: result.goalReached,
          grounded: result.grounded,
          turns: result.transcript.map((turn) => ({
            role: turn.role,
            content: turn.content.slice(0, MAX_LOGGED_TURN_CHARS),
            ...(turn.role === "agent"
              ? {
                  refused: turn.refused,
                  handedOff: turn.handedOff,
                  citedSources: turn.citedSources,
                  phantomCitation: turn.phantomCitation,
                }
              : {}),
          })),
        },
        "Scenario failed",
      );
    }
    return {
      suiteVersion: suite.version,
      generationMode: evalGenerationMode(),
      results: finished.results.map((result) => ({
        id: result.name,
        passed: result.passed,
        goalReached: result.goalReached,
        grounded: result.grounded,
        policy: scorePolicyAdherence(result, result.transcript),
      })),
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
          "Failed to delete ephemeral scenario suite workspace",
        );
      });
  }
}

/** Markdown table of a suite run. */
export function formatScenarioSuiteTable(report: ScenarioSuiteReport): string {
  const passed = report.results.filter((r) => r.passed).length;
  return [
    `# Scenario suite: ${report.suiteVersion}`,
    "",
    `- **Generation mode:** \`${report.generationMode}\``,
    `- **Passed:** ${passed} of ${report.results.length}`,
    "",
    `- **Policy adhered:** ${report.results.filter((r) => r.policy.adhered).length} of ${report.results.length}`,
    "",
    "| Scenario | Goal reached | Grounded | Refusal | Escalation | Approval | Passed |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: |",
    ...report.results.map(
      (r) =>
        `| ${r.id} | ${String(r.goalReached)} | ${String(r.grounded)} | ${String(r.policy.refusal)} | ${String(r.policy.escalation)} | ${String(r.policy.approval)} | ${String(r.passed)} |`,
    ),
    "",
  ].join("\n");
}

/**
 * Plays the suite k times (issue #602). Each run is a fresh workspace. The
 * first run must finish (it is the gated one); a later run that throws
 * counts as failing every scenario. The fake provider is deterministic, so
 * offline this only checks the mechanism; the nightly live run measures
 * real consistency.
 */
export async function runScenarioSuiteRepeated(
  k: number,
  options: Parameters<typeof runScenarioSuite>[0] = {},
): Promise<{
  reports: ScenarioSuiteReport[];
  consistency: ConsistencySummary;
}> {
  if (!Number.isInteger(k) || k < 1) {
    throw new Error(`Repeat count must be a positive integer (got ${k})`);
  }
  const first = await runScenarioSuite(options);
  const reports = [first];
  const runs = [first.results];
  for (let i = 1; i < k; i += 1) {
    try {
      const report = await runScenarioSuite(options);
      reports.push(report);
      runs.push(report.results);
    } catch (error) {
      // A run cut off by the token cap is not a failing run: stop repeating
      // (k shrinks to the runs that finished).
      if (isEvalBudgetError(error)) break;
      logger.warn(
        {
          run: i + 1,
          error: error instanceof Error ? error.message : String(error),
        },
        "A repeated scenario suite run failed; scored as failing every scenario",
      );
      runs.push([]);
    }
  }
  return { reports, consistency: scoreConsistency(runs) };
}

/** Markdown table of pass-all-k per scenario. */
export function formatConsistencyTable(summary: ConsistencySummary): string {
  return [
    `## Consistency: pass-all-${summary.k}`,
    "",
    `- **Pass-all-${summary.k}:** ${summary.passAllK} of ${summary.scenarios.length}`,
    `- **Mean pass rate:** ${summary.meanPassRate}`,
    "",
    `| Scenario | Passes (of ${summary.k}) | Pass-all-${summary.k} |`,
    "| :--- | :---: | :---: |",
    ...summary.scenarios.map(
      (s) => `| ${s.id} | ${s.passes} | ${String(s.passAllK)} |`,
    ),
    "",
  ].join("\n");
}
