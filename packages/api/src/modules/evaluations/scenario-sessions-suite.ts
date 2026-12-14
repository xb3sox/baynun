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

import { createDefaultModelGateway } from "../chat/model-gateway";
import { evalGenerationMode, seedEvalWorkspace } from "./benchmark-runner";
import { arabicKnowledgeBaseSchema } from "./golden-arabic";
import { createScriptedCustomerSimulator } from "./scenario-play";
import { createAgentResponder } from "./scenario-runner";
import {
  playMultiSessionScenario,
  scoreMultiSession,
  summarizeMultiSession,
} from "./scenario-sessions";

import type { IModelGateway } from "../core/contracts";
import type { ArabicKnowledgeChunk } from "./golden-arabic";
import type {
  MultiSessionScore,
  MultiSessionSummary,
} from "./scenario-sessions";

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

/** Plays every returning contact once and scores them. */
export async function runMultiSessionSuite(
  options: { suitePath?: string; gateway?: IModelGateway; now?: Date } = {},
): Promise<MultiSessionReport> {
  const { suite, chunks } = loadMultiSessionSuite(options.suitePath);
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
      now: options.now,
    });
    const simulator = createScriptedCustomerSimulator();
    const scores: MultiSessionScore[] = [];
    for (const scenario of suite.scenarios) {
      const played = await playMultiSessionScenario({
        scenario,
        simulator,
        respond,
      });
      scores.push(scoreMultiSession(scenario, played));
    }
    return {
      suiteVersion: suite.version,
      generationMode: evalGenerationMode(),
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
    `- **Repetition rate (lower is better):** ${summary.repetitionRate}`,
    `- **Memory recall:** ${summary.recallRate}`,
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
