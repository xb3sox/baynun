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
import { arabicKnowledgeBaseSchema } from "./golden-arabic";
import { createScriptedCustomerSimulator } from "./scenario-play";
import { executeEvalRun } from "./scenario-runner";

import type { IModelGateway } from "../core/contracts";
import type { ScenarioSuiteReport } from "./eval-gate";
import type { ArabicKnowledgeChunk } from "./golden-arabic";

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

/** Plays the suite once and returns each scenario's score. */
export async function runScenarioSuite(
  options: { suitePath?: string; gateway?: IModelGateway } = {},
): Promise<ScenarioSuiteReport> {
  const { suite, chunks } = loadScenarioSuite(options.suitePath);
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
    });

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
    return {
      suiteVersion: suite.version,
      generationMode: evalGenerationMode(),
      results: finished.results.map((result) => ({
        id: result.name,
        passed: result.passed,
        goalReached: result.goalReached,
        grounded: result.grounded,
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
    "| Scenario | Goal reached | Grounded | Passed |",
    "| :--- | :---: | :---: | :---: |",
    ...report.results.map(
      (r) =>
        `| ${r.id} | ${String(r.goalReached)} | ${String(r.grounded)} | ${String(r.passed)} |`,
    ),
    "",
  ].join("\n");
}
