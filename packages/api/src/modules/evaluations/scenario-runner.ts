import { and, asc, desc, eq, gte, lt, ne, or } from "@workspace/db";
import {
  agent,
  agentEvalRun,
  agentEvalScenario,
  agentRelease,
  agentVersion,
  aiCostEvent,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { checkWorkspaceSpendCap } from "../abuse/service";
import { cascadeModelFor } from "../ai/model-cascade";
import { agentChatModel, fallbackChatModel } from "../ai/model-catalog";
import { aiConfig } from "../ai/provider";
import { resolveWorkspaceEntitlements } from "../billing/entitlements";
import { isDirectiveTurn } from "../chat/directives";
import {
  screenRetrievedChunks,
  screenVisitorHistory,
} from "../chat/injection-guard";
import {
  createDefaultModelGateway,
  contextualFollowUpQuery,
  rewriteMultiTurnQuery,
} from "../chat/model-gateway";
import {
  buildGroundedSystemPrompt,
  interpolatePromptVariables,
} from "../chat/prompt-builder";
import {
  groundedFirstTurnCheck,
  isSelfContainedFollowUp,
  retrieveWithRewrite,
  rewriteFirstTurnQuery,
} from "../chat/query-rewrite";
import {
  createGroundingRefusalGuard,
  DEFAULT_REFUSAL_PHRASE,
} from "../chat/refusal-guard";
import { resolveWorkspaceTimeZone } from "../chat/service";
import {
  DEFAULT_CALIBRATED_THRESHOLD,
  DEFAULT_RETRIEVAL_LIMIT,
  retrieveWorkspaceChunks,
} from "../retrieval/retrieval-service";
import { budgetStop } from "./eval-budget";
import {
  createReplaySimulator,
  isFeedbackCase,
  toStoredFeedbackResult,
} from "./feedback-cases";
import { startReplyTurn } from "./reply-turn";
import {
  analyzeAgentReply,
  createModelCustomerSimulator,
  createScriptedCustomerSimulator,
  runScenario,
  toAgentMessage,
} from "./scenario-play";

import type { IModelGateway } from "../core/contracts";
import type { EvalBudget } from "./eval-budget";
import type { ReplyRecorder } from "./reply-turn";
import type { AgentResponder, CustomerSimulator } from "./scenario-play";
import type {
  EvalRunStatus,
  EvalScenarioResult,
  IAgentEvalRun,
} from "@workspace/db/schema";

/**
 * Simulated-customer runs (issue #511): every scenario of an agent is played
 * against one agent version (the draft: the latest version when the run
 * started) and scored; the run is stored for that version. A run plays the
 * same grounded pipeline as the chat (retrieval, refusal guard, prompt,
 * model), but stores no conversation and acts on no directive: a handoff,
 * lead or booking in a simulated chat is only scored.
 */

/**
 * A `running` run whose heartbeat is this old was cut off (restart, crash):
 * it reads as `errored`, and a new run may start. The heartbeat is bumped
 * before every scenario and after every agent reply, so a long run stays
 * fresh while it plays.
 */
export const EVAL_RUN_STALE_MS = 5 * 60_000;

/** The run was closed (stale) while it still played: stop, store nothing. */
const RUN_CLOSED = "The run is no longer running";

type AgentRow = typeof agent.$inferSelect;
type VersionRow = typeof agentVersion.$inferSelect;

interface UsageRecorder {
  (usage: {
    model: string;
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number;
    status?: "completed" | "aborted" | "errored";
  }): Promise<void>;
}

/** Live runs are metered like chat turns; offline runs cost nothing. */
function createUsageRecorder(
  workspaceId: string,
  agentId: string,
  isLive: boolean,
): UsageRecorder {
  return async (usage) => {
    if (!isLive) return;
    await db.insert(aiCostEvent).values({
      workspaceId,
      agentId,
      model: usage.model,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      estimatedCostUsd: usage.estimatedCostUsd.toFixed(6),
      status: usage.status ?? "completed",
    });
  };
}

/**
 * The agent version's side of a simulated chat: the chat pipeline without
 * storage, attachments or HTTP actions (a test never calls the business's
 * endpoints).
 */
export async function createAgentResponder(input: {
  workspaceId: string;
  agent: AgentRow;
  version: VersionRow;
  gateway: IModelGateway;
  recordUsage: UsageRecorder;
  /**
   * Live eval token cap: query rewrites run outside the gateway, so their
   * usage is charged here (generations are reserved by the gateway).
   */
  budget?: EvalBudget;
  now?: Date;
  /** Each reply's TTFT, latency and cost from the turn's start (#617). */
  onReply?: ReplyRecorder;
}): Promise<AgentResponder> {
  const { workspaceId, version } = input;
  const agentId = input.agent.id;
  const [orgRow] = await db
    .select({ name: organization.name, timeZone: organization.timeZone })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  const variables = Object.fromEntries(
    Object.entries(input.agent.promptVariables ?? {}).filter(
      ([, value]) => typeof value === "string" && value.trim().length > 0,
    ),
  );
  const baseInstructions = interpolatePromptVariables(version.systemPrompt, {
    ...variables,
    company_name: orgRow?.name ?? "our company",
  });
  const refusalPhrase = version.refusalPhrase || DEFAULT_REFUSAL_PHRASE;
  const timeZone = resolveWorkspaceTimeZone(
    input.agent.businessHours,
    orgRow?.timeZone,
  );
  const { plan } = await resolveWorkspaceEntitlements(workspaceId);
  const model = agentChatModel(version.modelName, plan);
  const refusalGuard = createGroundingRefusalGuard();

  return async ({ history, message, contactMemory }) => {
    // #617: measured from the turn's start, so the rewrite and retrieval
    // count toward TTFT and the rewrite toward cost.
    const turn = startReplyTurn({
      record: input.onReply,
      model,
      calculateCost: (name, prompt, completion) =>
        input.gateway.calculateCost(name, prompt, completion),
    });
    const recordRewriteUsage: UsageRecorder = async (usage) => {
      input.budget?.charge(usage.promptTokens + usage.completionTokens);
      turn.addCost(usage.estimatedCostUsd);
      await input.recordUsage(usage);
    };
    // As the chat (#606): earlier flagged turns and injected source lines are
    // withheld from the model.
    const priorHistory = screenVisitorHistory(
      history.map((turn) => ({
        role:
          turn.role === "customer" ? ("user" as const) : ("assistant" as const),
        content: turn.content,
      })),
    );
    // As the chat: the first turn gets the first-turn rewrite (#616), a
    // follow-up the multi-turn one unless it is self-contained, and the
    // visitor's own words are searched while it runs (#617).
    // As the chat: a follow-up that needs rewriting has its contextual query
    // searched meanwhile, the rewrite's fallback (#617).
    const followUpFallback =
      priorHistory.length > 0 && !isSelfContainedFollowUp(message, priorHistory)
        ? contextualFollowUpQuery(priorHistory, message)
        : undefined;
    const { retrieval: retrieved } = await retrieveWithRewrite({
      query: message,
      rewrite: async (dropped) =>
        priorHistory.length === 0
          ? (
              await rewriteFirstTurnQuery({
                query: message,
                abortSignal: dropped,
                onUsage: recordRewriteUsage,
              })
            ).queries
          : isSelfContainedFollowUp(message, priorHistory)
            ? [message]
            : [
                await rewriteMultiTurnQuery({
                  history: priorHistory,
                  latestQuery: message,
                  fallbackQuery: followUpFallback,
                  onUsage: recordRewriteUsage,
                }),
              ],
      retrieve: (query) =>
        retrieveWorkspaceChunks({
          workspaceId,
          agentId,
          query,
          scoreThreshold: DEFAULT_CALIBRATED_THRESHOLD,
        }),
      limit: DEFAULT_RETRIEVAL_LIMIT,
      isGrounded:
        priorHistory.length === 0
          ? groundedFirstTurnCheck(message, DEFAULT_CALIBRATED_THRESHOLD)
          : undefined,
      fallbackQuery: followUpFallback,
    });
    const retrieval = {
      ...retrieved,
      chunks: screenRetrievedChunks(retrieved.chunks),
    };
    const refusal = refusalGuard.evaluate({
      query: message,
      chunks: retrieval.chunks,
      refusalPhrase,
      minDenseScore: DEFAULT_CALIBRATED_THRESHOLD,
    });
    // As the chat: a handoff, booking or contact turn reaches the model
    // without sources, so it can emit its directive.
    const directiveIntent = [
      ...priorHistory
        .filter((turn) => turn.role === "user")
        .slice(-2)
        .map((turn) => turn.content),
      message,
    ].some((text) => isDirectiveTurn(text));
    if (
      refusal.shouldRefuse &&
      !(refusal.reason === "no_grounded_chunks" && directiveIntent)
    ) {
      turn.finish();
      return {
        content: refusal.refusalText,
        refused: true,
        handedOff: false,
        citedSources: 0,
        phantomCitation: false,
      };
    }

    // The text stream has the directives removed: the raw text (read for
    // the handoff directive) comes from onFinish, where the gateway has one.
    let rawText: string | undefined;
    let answeredModel = model;
    let incomplete: "aborted" | "errored" | undefined;
    const stream = await input.gateway.streamText(
      turn.instrument({
        workspaceId,
        agentId,
        model,
        fallbackModel: fallbackChatModel(model),
        // Issue #610: the evals play the turn as production does, so they
        // measure the cascade's quality and its cost.
        cascadeModel: cascadeModelFor({
          agentId,
          model,
          hasTools: false,
          config: aiConfig,
        }),
        onCascadeEscalation: async (attempt) => {
          await input.recordUsage({
            model: attempt.model,
            promptTokens: attempt.promptTokens,
            completionTokens: attempt.completionTokens,
            estimatedCostUsd: input.gateway.calculateCost(
              attempt.model,
              attempt.promptTokens,
              attempt.completionTokens,
            ),
            status: "completed",
          });
        },
        onFinish: async (finish) => {
          rawText = finish.text;
          answeredModel = finish.model;
        },
        onIncomplete: async (usage) => {
          incomplete = usage.status;
          answeredModel = usage.model;
        },
        temperature: version.temperature,
        maxTokens: version.maxTokens,
        systemInstructions: buildGroundedSystemPrompt({
          baseInstructions,
          refusalPhrase,
          chunks: retrieval.chunks,
          directives: { timeZone, now: input.now ?? new Date() },
          replyStyle: version.replyStyle,
          contactMemory,
        }),
        messages: [
          ...priorHistory.map((turn) =>
            turn.role === "user"
              ? { ...turn, content: toAgentMessage(turn.content) }
              : turn,
          ),
          { role: "user", content: toAgentMessage(message) },
        ],
      }),
    );
    const visibleText = await turn.readText(stream);
    const metrics = await stream.getMetrics();
    await input.recordUsage({
      model: answeredModel,
      ...metrics,
      status: incomplete ?? "completed",
    });
    // A cut-off reply is never scored: the scenario is stored as failed.
    if (incomplete) throw new Error(`The agent's reply was ${incomplete}`);
    turn.finish();
    return analyzeAgentReply({
      rawText: rawText ?? visibleText,
      sourceCount: retrieval.chunks.length,
      refusalPhrase,
      timeZone,
    });
  };
}

/**
 * Plays every scenario of the run's agent against the run's version and
 * stores the results. Never throws: a run that cannot be played is stored as
 * `errored`. `gateway` and `simulator` are for tests; by default a live
 * provider plays both sides, and offline (tests, CI) the deterministic
 * gateway answers a scripted customer.
 */
export async function executeEvalRun(input: {
  runId: string;
  gateway?: IModelGateway;
  simulator?: CustomerSimulator;
  now?: Date;
  /**
   * Live eval token cap (#602): query rewrites (outside the gateway) are
   * charged to it, and no turn starts once it is reached.
   */
  budget?: EvalBudget;
  /** Each of the agent's replies, measured from the turn's start (#617). */
  onReply?: ReplyRecorder;
}): Promise<void> {
  const [run] = await db
    .select()
    .from(agentEvalRun)
    .where(eq(agentEvalRun.id, input.runId))
    .limit(1);
  if (!run || run.status !== "running") return;

  try {
    const [foundAgent] = await db
      .select()
      .from(agent)
      .where(
        and(eq(agent.id, run.agentId), eq(agent.workspaceId, run.workspaceId)),
      )
      .limit(1);
    const [version] = await db
      .select()
      .from(agentVersion)
      .where(
        and(
          eq(agentVersion.id, run.versionId),
          eq(agentVersion.agentId, run.agentId),
        ),
      )
      .limit(1);
    if (!foundAgent || !version) {
      throw new Error("The run's agent or version no longer exists");
    }
    const scenarios = await db
      .select()
      .from(agentEvalScenario)
      .where(
        and(
          eq(agentEvalScenario.workspaceId, run.workspaceId),
          eq(agentEvalScenario.agentId, run.agentId),
        ),
      )
      .orderBy(asc(agentEvalScenario.createdAt), asc(agentEvalScenario.id));

    const isLive = run.simulator === "live";
    const recordUsage = createUsageRecorder(
      run.workspaceId,
      run.agentId,
      isLive,
    );
    const { budget } = input;
    const gateway = input.gateway ?? createDefaultModelGateway();
    const simulator = createReplaySimulator(
      input.simulator ??
        (isLive
          ? createModelCustomerSimulator({
              gateway,
              workspaceId: run.workspaceId,
              agentId: run.agentId,
              model: aiConfig.utilityModel,
              onUsage: recordUsage,
            })
          : createScriptedCustomerSimulator()),
    );
    const respond = await createAgentResponder({
      workspaceId: run.workspaceId,
      agent: foundAgent,
      version,
      gateway,
      recordUsage,
      budget,
      now: input.now,
      onReply: input.onReply,
    });

    // Keeps the run fresh while a long chat plays (see EVAL_RUN_STALE_MS).
    const respondAndBeat: AgentResponder = async (turn) => {
      if (budget?.isExhausted()) throw budgetStop();
      const reply = await respond(turn);
      await touchRun(run.id);
      return reply;
    };

    // Issue #611: feedback cases are also played on the live release's
    // version, so the draft is scored against what customers get today.
    const baselineVersion = scenarios.some(isFeedbackCase)
      ? await liveVersionOf(run.agentId, run.versionId)
      : null;
    const respondBaseline = baselineVersion
      ? await createAgentResponder({
          workspaceId: run.workspaceId,
          agent: foundAgent,
          version: baselineVersion,
          gateway,
          recordUsage,
          now: input.now,
        })
      : null;
    const respondBaselineAndBeat: AgentResponder | null = respondBaseline
      ? async (turn) => {
          const reply = await respondBaseline(turn);
          await touchRun(run.id);
          return reply;
        }
      : null;

    const play = async (
      scenario: (typeof scenarios)[number],
      respondWith: AgentResponder,
    ) => {
      if (!(await touchRun(run.id))) throw new Error(RUN_CLOSED);
      // A live run is metered: it stops at the workspace's spend cap, as a
      // chat does, instead of spending past it.
      if (isLive && !(await checkWorkspaceSpendCap(run.workspaceId)).allowed) {
        throw new Error("The workspace reached its monthly AI spend cap");
      }
      return runScenario({
        scenario,
        simulator,
        respond: respondWith,
        onError: (error) =>
          logger.warn(
            { error, runId: run.id, scenarioId: scenario.id },
            "A simulated-customer chat could not be played",
          ),
      });
    };

    const results: EvalScenarioResult[] = [];
    for (const scenario of scenarios) {
      const result = await play(scenario, respondAndBeat);
      if (respondBaselineAndBeat && isFeedbackCase(scenario)) {
        const baseline = await play(scenario, respondBaselineAndBeat);
        result.baseline = baseline.error
          ? { passed: false, error: baseline.error }
          : { passed: baseline.passed };
      }
      // Privacy (issue #611): a feedback case's chat and name are never
      // stored with the run, so erasing the conversation (which erases the
      // case) leaves none of the customer's words behind.
      results.push(
        isFeedbackCase(scenario) ? toStoredFeedbackResult(result) : result,
      );
    }
    const passedCount = results.filter((result) => result.passed).length;
    await finishRun(run.id, {
      baselineVersionId: baselineVersion?.id ?? null,
      status:
        results.length > 0 && passedCount === results.length
          ? "passed"
          : "failed",
      scenarioCount: results.length,
      passedCount,
      results,
    });
  } catch (error) {
    if (error instanceof Error && error.message === RUN_CLOSED) {
      logger.warn({ runId: run.id }, "A closed simulated-customer run stopped");
      return;
    }
    logger.error({ error, runId: run.id }, "Simulated-customer run failed");
    await finishRun(run.id, { status: "errored" }).catch((finishError) =>
      logger.error(
        { error: finishError, runId: run.id },
        "Storing a failed simulated-customer run failed",
      ),
    );
  }
}

/** Bumps the heartbeat; false once the run is no longer `running`. */
async function touchRun(runId: string): Promise<boolean> {
  const touched = await db
    .update(agentEvalRun)
    .set({ heartbeatAt: new Date() })
    .where(and(eq(agentEvalRun.id, runId), eq(agentEvalRun.status, "running")))
    .returning({ id: agentEvalRun.id });
  return touched.length > 0;
}

async function finishRun(
  runId: string,
  outcome: {
    status: Exclude<EvalRunStatus, "running">;
    scenarioCount?: number;
    passedCount?: number;
    results?: EvalScenarioResult[];
    baselineVersionId?: string | null;
  },
): Promise<void> {
  const finished = await db
    .update(agentEvalRun)
    .set({ ...outcome, completedAt: new Date() })
    .where(and(eq(agentEvalRun.id, runId), eq(agentEvalRun.status, "running")))
    .returning({ id: agentEvalRun.id });
  if (finished.length === 0) {
    logger.warn(
      { runId, status: outcome.status },
      "A simulated-customer run was closed before it finished: its results were not stored",
    );
  }
}

/**
 * The version customers get today: the latest release's, unless it is the
 * version under test (nothing to compare) or there is no release yet.
 */
async function liveVersionOf(
  agentId: string,
  testedVersionId: string,
): Promise<VersionRow | null> {
  const [live] = await db
    .select({ version: agentVersion })
    .from(agentRelease)
    .innerJoin(agentVersion, eq(agentVersion.id, agentRelease.versionId))
    .where(eq(agentRelease.agentId, agentId))
    .orderBy(desc(agentRelease.publishedAt), desc(agentRelease.id))
    .limit(1);
  if (!live || live.version.id === testedVersionId) return null;
  return live.version;
}

/** Runs with no heartbeat since this time were cut off. */
export function staleRunCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - EVAL_RUN_STALE_MS);
}

/** A run cut off while `running` (restart, crash) reads as `errored`. */
export function effectiveRunStatus(
  run: Pick<IAgentEvalRun, "status" | "heartbeatAt">,
  now: Date = new Date(),
): EvalRunStatus {
  return run.status === "running" && run.heartbeatAt < staleRunCutoff(now)
    ? "errored"
    : run.status;
}

/**
 * The publish gate (owner setting `blockPublishOnFailedEval`): the version's
 * most recent finished run must have passed, and must have started after the
 * last scenario was added or changed. A version never run, whose last run
 * failed, errored or was cut off, or whose scenarios changed since, is
 * blocked. A run still playing is skipped.
 */
export async function hasPassingEvalRun(
  agentId: string,
  versionId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [latest] = await db
    .select({
      status: agentEvalRun.status,
      heartbeatAt: agentEvalRun.heartbeatAt,
      createdAt: agentEvalRun.createdAt,
    })
    .from(agentEvalRun)
    .where(
      and(
        eq(agentEvalRun.agentId, agentId),
        eq(agentEvalRun.versionId, versionId),
        or(
          ne(agentEvalRun.status, "running"),
          lt(agentEvalRun.heartbeatAt, staleRunCutoff(now)),
        ),
      ),
    )
    .orderBy(desc(agentEvalRun.createdAt), desc(agentEvalRun.id))
    .limit(1);
  if (!latest || effectiveRunStatus(latest, now) !== "passed") return false;
  const [changed] = await db
    .select({ id: agentEvalScenario.id })
    .from(agentEvalScenario)
    .where(
      and(
        eq(agentEvalScenario.agentId, agentId),
        gte(agentEvalScenario.updatedAt, latest.createdAt),
      ),
    )
    .limit(1);
  return !changed;
}
