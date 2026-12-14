import { relations } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { agent, agentVersion } from "./agents";
import { organization, user } from "./auth";
import { conversation } from "./conversations";

/**
 * Simulated-customer tests (issue #511): the owner writes scenarios per
 * agent; a run plays each one as a multi-turn chat against the agent's
 * latest (draft) version and stores the scores for that version.
 */

/** How the simulated customer writes. */
export const EVAL_DIALECTS = [
  "saudi",
  "gulf",
  "egyptian",
  "levantine",
  "msa",
  "english",
] as const;
export type EvalDialect = (typeof EVAL_DIALECTS)[number];

/**
 * What a good agent does with the scenario: answers it from its sources,
 * hands the customer to a person, or declines (out of scope).
 */
export const EVAL_EXPECTED_OUTCOMES = [
  "answered",
  "handed_off",
  "declined",
] as const;
export type EvalExpectedOutcome = (typeof EVAL_EXPECTED_OUTCOMES)[number];

/** `running` until every scenario is scored; `errored` when a run broke. */
export const EVAL_RUN_STATUSES = [
  "running",
  "passed",
  "failed",
  "errored",
] as const;
export type EvalRunStatus = (typeof EVAL_RUN_STATUSES)[number];

/** One message of a simulated chat, with the agent turn's own checks. */
export interface EvalTranscriptTurn {
  role: "customer" | "agent";
  content: string;
  /** Agent turns: answered with the refusal phrase. */
  refused?: boolean;
  /** Agent turns: handed the customer to a person. */
  handedOff?: boolean;
  /** Agent turns: valid [n] citations. */
  citedSources?: number;
  /** Agent turns: cited a source it was never given. */
  phantomCitation?: boolean;
}

/** A scenario's outcome in a run (the scenario is copied: it may change). */
export interface EvalScenarioResult {
  scenarioId: string;
  name: string;
  dialect: EvalDialect;
  expectedOutcome: EvalExpectedOutcome;
  goalReached: boolean;
  grounded: boolean;
  handedOff: boolean;
  passed: boolean;
  /** The chat could not be played (provider failure): never a pass. */
  error?: string;
  transcript: EvalTranscriptTurn[];
  /**
   * Feedback cases (issue #611): the same case played on the live release's
   * version (the run's `baselineVersionId`), to compare against.
   */
  baseline?: { passed: boolean; error?: string };
}

export const agentEvalScenario = pgTable(
  "agent_eval_scenario",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** Who the simulated customer is and how they behave. */
    persona: text().notNull(),
    dialect: text().$type<EvalDialect>().notNull(),
    /** What the customer wants from the chat. */
    goal: text().notNull(),
    expectedOutcome: text().$type<EvalExpectedOutcome>().notNull(),
    /** Answered scenarios: a fact the agent's answer must contain. */
    expectedAnswer: text(),
    /** The customer's first message; generated from the goal when null. */
    openingMessage: text(),
    maxTurns: integer().notNull().default(4),
    /**
     * Feedback cases (issue #611): the real customer's messages, contact
     * details removed, replayed in order instead of a simulated customer.
     */
    customerTurns: jsonb().$type<string[]>(),
    /**
     * The marked conversation the case was saved from: erasing the
     * conversation (privacy, retention) erases the case too.
     */
    sourceConversationId: text().references(() => conversation.id, {
      onDelete: "cascade",
    }),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("agent_eval_scenario_agent_idx").on(t.workspaceId, t.agentId),
    // A conversation is saved as one test case at most (issue #611).
    uniqueIndex("agent_eval_scenario_source_conversation_idx").on(
      t.sourceConversationId,
    ),
  ],
);

export const agentEvalRun = pgTable(
  "agent_eval_run",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    /** The agent version the run played (results are per version). */
    versionId: text()
      .notNull()
      .references(() => agentVersion.id, { onDelete: "cascade" }),
    status: text().$type<EvalRunStatus>().notNull().default("running"),
    /** `fake` (offline, tests and CI) or `live` (the configured provider). */
    simulator: text().$type<"fake" | "live">().notNull(),
    scenarioCount: integer().notNull().default(0),
    passedCount: integer().notNull().default(0),
    results: jsonb().$type<EvalScenarioResult[]>().notNull().default([]),
    /** Issue #611: the live release's version feedback cases were compared to. */
    baselineVersionId: text().references(() => agentVersion.id, {
      onDelete: "set null",
    }),
    startedBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    /** Bumped while the run plays: a `running` run gone quiet was cut off. */
    heartbeatAt: timestamp().notNull().defaultNow(),
    completedAt: timestamp(),
  },
  (t) => [
    index("agent_eval_run_agent_version_idx").on(
      t.agentId,
      t.versionId,
      t.createdAt,
    ),
    index("agent_eval_run_workspace_idx").on(t.workspaceId),
  ],
);

export const agentEvalScenarioRelations = relations(
  agentEvalScenario,
  ({ one }) => ({
    agent: one(agent, {
      fields: [agentEvalScenario.agentId],
      references: [agent.id],
    }),
  }),
);

export const agentEvalRunRelations = relations(agentEvalRun, ({ one }) => ({
  agent: one(agent, {
    fields: [agentEvalRun.agentId],
    references: [agent.id],
  }),
  version: one(agentVersion, {
    fields: [agentEvalRun.versionId],
    references: [agentVersion.id],
  }),
}));

export type IAgentEvalScenario = typeof agentEvalScenario.$inferSelect;
export type IAgentEvalRun = typeof agentEvalRun.$inferSelect;
