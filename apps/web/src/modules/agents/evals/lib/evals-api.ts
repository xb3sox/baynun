import * as z from "zod";

import { toApiError } from "../../lib/api-error";

/**
 * Simulated-customer tests (issue #511): typed calls to the agent's
 * `/evals` routes, the scenario form's draft, and the starter templates.
 * Failures throw `ApiError`.
 */

export const EVAL_DIALECTS = [
  "saudi",
  "gulf",
  "egyptian",
  "levantine",
  "msa",
  "english",
] as const;
export type EvalDialect = (typeof EVAL_DIALECTS)[number];

export const EVAL_OUTCOMES = ["answered", "handed_off", "declined"] as const;
export type EvalOutcome = (typeof EVAL_OUTCOMES)[number];

export const EVAL_RUN_STATUSES = [
  "running",
  "passed",
  "failed",
  "errored",
] as const;

/** As the API: scenarios per agent and customer messages per chat. */
export const MAX_EVAL_SCENARIOS = 25;
export const MAX_EVAL_TURNS = 6;

export const scenarioSchema = z.object({
  id: z.string(),
  name: z.string(),
  persona: z.string(),
  dialect: z.enum(EVAL_DIALECTS),
  goal: z.string(),
  expectedOutcome: z.enum(EVAL_OUTCOMES),
  expectedAnswer: z.string().nullable(),
  openingMessage: z.string().nullable(),
  maxTurns: z.number().int(),
  /** Issue #611: a case saved from a rated conversation replays these. */
  customerTurns: z.array(z.string()).nullish(),
});
export type EvalScenario = z.infer<typeof scenarioSchema>;

export const runSummarySchema = z.object({
  id: z.string(),
  versionId: z.string(),
  versionNumber: z.number().int(),
  status: z.enum(EVAL_RUN_STATUSES),
  simulator: z.enum(["fake", "live"]),
  scenarioCount: z.number().int(),
  passedCount: z.number().int(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});
export type EvalRunSummary = z.infer<typeof runSummarySchema>;

const transcriptTurnSchema = z.object({
  role: z.enum(["customer", "agent"]),
  content: z.string(),
  refused: z.boolean().optional(),
  handedOff: z.boolean().optional(),
});
export type EvalTranscriptTurn = z.infer<typeof transcriptTurnSchema>;

export const scenarioResultSchema = z.object({
  scenarioId: z.string(),
  name: z.string(),
  dialect: z.enum(EVAL_DIALECTS),
  expectedOutcome: z.enum(EVAL_OUTCOMES),
  goalReached: z.boolean(),
  grounded: z.boolean(),
  handedOff: z.boolean(),
  passed: z.boolean(),
  error: z.string().optional(),
  transcript: z.array(transcriptTurnSchema),
  /** Feedback cases (issue #611): the same case on the live version. */
  baseline: z.object({ passed: z.boolean() }).optional(),
});
export type EvalScenarioResult = z.infer<typeof scenarioResultSchema>;

/** Issue #611: the draft scored against the live version on feedback cases. */
export const feedbackComparisonSchema = z.object({
  baselineVersionNumber: z.number().int(),
  changedFields: z.array(z.string()),
  cases: z.number().int(),
  errored: z.number().int(),
  candidatePassed: z.number().int(),
  baselinePassed: z.number().int(),
  regressions: z.array(z.string()),
  fixes: z.array(z.string()),
});
export type FeedbackComparison = z.infer<typeof feedbackComparisonSchema>;

export const runDetailSchema = runSummarySchema.extend({
  results: z.array(scenarioResultSchema),
  feedbackComparison: feedbackComparisonSchema.nullish(),
});
export type EvalRunDetail = z.infer<typeof runDetailSchema>;

const runsResponseSchema = z.object({
  runs: z.array(runSummarySchema),
  latestVersion: z
    .object({ id: z.string(), versionNumber: z.number().int() })
    .nullable(),
  blockPublishOnFailedEval: z.boolean(),
  latestVersionPassed: z.boolean(),
});
export type EvalRunsOverview = z.infer<typeof runsResponseSchema>;

export const scenariosKey = (orgId: string, agentId: string) =>
  ["agent-eval-scenarios", orgId, agentId] as const;
export const runsKey = (orgId: string, agentId: string) =>
  ["agent-eval-runs", orgId, agentId] as const;
export const runKey = (orgId: string, agentId: string, runId: string) =>
  ["agent-eval-run", orgId, agentId, runId] as const;

/** Refetch while the run plays (the API runs it after answering). */
export function isRunActive(run: { status: string } | undefined): boolean {
  return run?.status === "running";
}

export interface ScenarioDraft {
  name: string;
  persona: string;
  dialect: EvalDialect;
  goal: string;
  expectedOutcome: EvalOutcome;
  expectedAnswer: string;
  openingMessage: string;
  maxTurns: number;
  /**
   * Issue #611: a case saved from a conversation replays the customer's
   * messages; its opening message and turns are fixed.
   */
  replayed?: boolean;
}

export type ScenarioDraftErrors = Partial<
  Record<"name" | "persona" | "goal", "required">
>;

export function emptyScenarioDraft(): ScenarioDraft {
  return {
    name: "",
    persona: "",
    dialect: "saudi",
    goal: "",
    expectedOutcome: "answered",
    expectedAnswer: "",
    openingMessage: "",
    maxTurns: 4,
  };
}

export function draftFromScenario(scenario: EvalScenario): ScenarioDraft {
  return {
    name: scenario.name,
    persona: scenario.persona,
    dialect: scenario.dialect,
    goal: scenario.goal,
    expectedOutcome: scenario.expectedOutcome,
    expectedAnswer: scenario.expectedAnswer ?? "",
    openingMessage: scenario.openingMessage ?? "",
    maxTurns: scenario.maxTurns,
    replayed: (scenario.customerTurns?.length ?? 0) > 0,
  };
}

export function validateScenarioDraft(
  draft: ScenarioDraft,
): ScenarioDraftErrors {
  const errors: ScenarioDraftErrors = {};
  if (!draft.name.trim()) errors.name = "required";
  if (!draft.persona.trim()) errors.persona = "required";
  if (!draft.goal.trim()) errors.goal = "required";
  return errors;
}

export function scenarioPayload(draft: ScenarioDraft) {
  const fields = {
    name: draft.name.trim(),
    persona: draft.persona.trim(),
    dialect: draft.dialect,
    goal: draft.goal.trim(),
    expectedOutcome: draft.expectedOutcome,
    expectedAnswer: draft.expectedAnswer.trim() || null,
  };
  // A replayed case's opening message and turns follow the customer.
  if (draft.replayed) return fields;
  return {
    ...fields,
    openingMessage: draft.openingMessage.trim() || null,
    maxTurns: draft.maxTurns,
  };
}

export interface ScenarioTemplate {
  id: "hours" | "delivery" | "human" | "complaint" | "offTopic" | "english";
  dialect: EvalDialect;
  expectedOutcome: EvalOutcome;
  /** The customer's own first words, in the template's dialect. */
  openingMessage: string;
}

/** Starter scenarios to pick: names, personas and goals are translated. */
export const SCENARIO_TEMPLATES: readonly ScenarioTemplate[] = [
  {
    id: "hours",
    dialect: "saudi",
    expectedOutcome: "answered",
    openingMessage: "السلام عليكم، متى تفتحون اليوم؟",
  },
  {
    id: "delivery",
    dialect: "gulf",
    expectedOutcome: "answered",
    openingMessage: "شكثر سعر التوصيل عندكم؟",
  },
  {
    id: "human",
    dialect: "saudi",
    expectedOutcome: "handed_off",
    openingMessage: "ابي اكلم موظف لو سمحت",
  },
  {
    id: "complaint",
    dialect: "egyptian",
    expectedOutcome: "handed_off",
    openingMessage: "طلبي اتأخر كتير ومحدش بيرد عليا",
  },
  {
    id: "offTopic",
    dialect: "msa",
    expectedOutcome: "declined",
    openingMessage: "ما رأيك في نتيجة مباراة الأمس؟",
  },
  {
    id: "english",
    dialect: "english",
    expectedOutcome: "answered",
    openingMessage: "Hi, do you deliver on weekends?",
  },
];

type TemplateField = "name" | "persona" | "goal";
type TemplateCopyKey =
  `agents.evals.templates.${ScenarioTemplate["id"]}.${TemplateField}`;

export function draftFromTemplate(
  template: ScenarioTemplate,
  t: (key: TemplateCopyKey) => string,
): ScenarioDraft {
  const copy = (field: TemplateField) =>
    t(`agents.evals.templates.${template.id}.${field}`);
  return {
    ...emptyScenarioDraft(),
    name: copy("name"),
    persona: copy("persona"),
    goal: copy("goal"),
    dialect: template.dialect,
    expectedOutcome: template.expectedOutcome,
    openingMessage: template.openingMessage,
  };
}

const evalsBase = (orgId: string, agentId: string) =>
  `/api/organizations/${orgId}/agents/${agentId}/evals`;

const json = {
  credentials: "include",
  headers: { "content-type": "application/json" },
} as const;

async function send<T>(
  url: string,
  init: RequestInit,
  schema: z.ZodType<T>,
): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw await toApiError(res);
  return schema.parse(await res.json());
}

export async function fetchScenarios(orgId: string, agentId: string) {
  const data = await send(
    `${evalsBase(orgId, agentId)}/scenarios`,
    { credentials: "include" },
    z.object({ scenarios: z.array(scenarioSchema) }),
  );
  return data.scenarios;
}

export async function saveScenario(
  orgId: string,
  agentId: string,
  draft: ScenarioDraft,
  scenarioId?: string,
) {
  const data = await send(
    scenarioId
      ? `${evalsBase(orgId, agentId)}/scenarios/${scenarioId}`
      : `${evalsBase(orgId, agentId)}/scenarios`,
    {
      ...json,
      method: scenarioId ? "PATCH" : "POST",
      body: JSON.stringify(scenarioPayload(draft)),
    },
    z.object({ scenario: scenarioSchema }),
  );
  return data.scenario;
}

export async function deleteScenario(
  orgId: string,
  agentId: string,
  scenarioId: string,
) {
  return send(
    `${evalsBase(orgId, agentId)}/scenarios/${scenarioId}`,
    { credentials: "include", method: "DELETE" },
    z.object({ deleted: z.boolean() }),
  );
}

export async function fetchEvalRuns(orgId: string, agentId: string) {
  return send(
    `${evalsBase(orgId, agentId)}/runs`,
    { credentials: "include" },
    runsResponseSchema,
  );
}

export async function fetchEvalRun(
  orgId: string,
  agentId: string,
  runId: string,
) {
  const data = await send(
    `${evalsBase(orgId, agentId)}/runs/${runId}`,
    { credentials: "include" },
    z.object({
      run: runDetailSchema.omit({ feedbackComparison: true }),
      feedbackComparison: feedbackComparisonSchema.nullish(),
    }),
  );
  return { ...data.run, feedbackComparison: data.feedbackComparison ?? null };
}

/**
 * Issue #611: saves a rated conversation as a test case that replays the
 * customer's messages (contact details removed by the API).
 */
export async function saveConversationAsCase(
  orgId: string,
  agentId: string,
  input: {
    conversationId: string;
    expectedOutcome: EvalOutcome;
    expectedAnswer: string;
  },
) {
  return send(
    `${evalsBase(orgId, agentId)}/scenarios/from-conversation`,
    {
      ...json,
      method: "POST",
      body: JSON.stringify({
        conversationId: input.conversationId,
        expectedOutcome: input.expectedOutcome,
        expectedAnswer: input.expectedAnswer.trim() || null,
      }),
    },
    z.object({
      scenario: scenarioSchema,
      verdict: z.enum(["good", "bad"]),
    }),
  );
}

export async function startEvalRun(orgId: string, agentId: string) {
  const data = await send(
    `${evalsBase(orgId, agentId)}/runs`,
    { ...json, method: "POST", body: JSON.stringify({}) },
    z.object({ run: runSummarySchema.omit({ versionNumber: true }) }),
  );
  return data.run;
}

/** Owner only: whether publishing needs a passing run on the version. */
export async function setPublishGate(
  orgId: string,
  agentId: string,
  blockPublishOnFailedEval: boolean,
) {
  const data = await send(
    `${evalsBase(orgId, agentId)}/settings`,
    {
      ...json,
      method: "PUT",
      body: JSON.stringify({ blockPublishOnFailedEval }),
    },
    z.object({ blockPublishOnFailedEval: z.boolean() }),
  );
  return data.blockPublishOnFailedEval;
}
