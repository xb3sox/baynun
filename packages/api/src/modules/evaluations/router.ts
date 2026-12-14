import { Hono } from "hono";
import * as z from "zod";

import { and, asc, count, desc, eq, inArray, lt, sql } from "@workspace/db";
import {
  agent,
  agentEvalRun,
  agentEvalScenario,
  agentVersion,
  contact,
  conversation,
  EVAL_DIALECTS,
  EVAL_EXPECTED_OUTCOMES,
  message,
  messageFeedback,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceMembership,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import { assertWorkspaceSpendCap } from "../abuse/service";
import {
  AGENT_VERSION_CONFIG_FIELDS,
  diffAgentConfigs,
} from "../agents/config-diff";
import { assertChatConfigured, isChatLive } from "../ai/provider";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import { assertAgentInWorkspace, requestWaitUntil } from "../chat/service";
import {
  buildCustomerTurns,
  changesReplayInputs,
  compareFeedbackResults,
  feedbackVerdict,
  guessDialect,
} from "./feedback-cases";
import {
  effectiveRunStatus,
  executeEvalRun,
  hasPassingEvalRun,
  staleRunCutoff,
} from "./scenario-runner";

import type { Context, Next } from "hono";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Simulated-customer tests (issue #511), under `/agents/:agentId/evals`:
 * members read scenarios and runs; admins (`agent:update`) write scenarios
 * and start runs; the owner (`agent:publish`) sets whether a failed run
 * blocks publishing.
 */

/** Scenarios per agent: one run plays them all, one after another. */
export const MAX_EVAL_SCENARIOS = 25;
/** Customer messages per scenario chat. */
export const MAX_EVAL_TURNS = 6;
const RUNS_LISTED = 20;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => value || null);

const scenarioFields = {
  name: z.string().trim().min(1).max(100),
  persona: z.string().trim().min(1).max(1000),
  dialect: z.enum(EVAL_DIALECTS),
  goal: z.string().trim().min(1).max(500),
  expectedOutcome: z.enum(EVAL_EXPECTED_OUTCOMES),
  expectedAnswer: optionalText(300),
  openingMessage: optionalText(1000),
  maxTurns: z.number().int().min(1).max(MAX_EVAL_TURNS),
};

const createScenarioSchema = z.object({
  ...scenarioFields,
  maxTurns: scenarioFields.maxTurns.optional(),
});

const updateScenarioSchema = z
  .object(scenarioFields)
  .partial()
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");

const settingsSchema = z.object({ blockPublishOnFailedEval: z.boolean() });

/** Issue #611: a rated conversation saved as a test case. */
const fromConversationSchema = z.object({
  conversationId: z.string().trim().min(1).max(100),
  name: scenarioFields.name.optional(),
  /** What the agent should have done (a bad case: not what it did). */
  expectedOutcome: scenarioFields.expectedOutcome,
  expectedAnswer: scenarioFields.expectedAnswer,
  dialect: scenarioFields.dialect.optional(),
});

/** Longest customer message a case keeps (as the widget). */
const MAX_CASE_MESSAGE_CHARS = 1000;
/** Messages read from a conversation to find its customer turns. */
const CASE_MESSAGES_READ = 200;

const membership = (c: Context, next: Next) =>
  enforceMembership({ organizationId: c.req.param("id") ?? "" })(c, next);

const canEdit = (c: Context, next: Next) =>
  enforceOrganizationPermission({
    organizationId: c.req.param("id"),
    permissions: { agent: ["update"] },
  })(c, next);

const canPublish = (c: Context, next: Next) =>
  enforceOrganizationPermission({
    organizationId: c.req.param("id"),
    permissions: { agent: ["publish"] },
  })(c, next);

function caseExists(): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, {
    code: "eval.case_exists",
    message: "This conversation is already a test case",
  });
}

function scenarioNotFound(): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: "Scenario not found",
  });
}

function scenarioScope(workspaceId: string, agentId: string, id: string) {
  return and(
    eq(agentEvalScenario.id, id),
    eq(agentEvalScenario.workspaceId, workspaceId),
    eq(agentEvalScenario.agentId, agentId),
  );
}

/**
 * Inserts a scenario unless the agent is at its limit. The agent row is
 * locked so two saves at once cannot both pass the limit.
 */
async function insertScenarioUnderLimit(
  tx: Tx,
  values: typeof agentEvalScenario.$inferInsert,
  /** Runs under the lock, before the insert (e.g. a duplicate check). */
  beforeInsert?: () => Promise<void>,
) {
  await tx
    .select({ id: agent.id })
    .from(agent)
    .where(eq(agent.id, values.agentId))
    .for("update");
  await beforeInsert?.();
  const [existing] = await tx
    .select({ n: count() })
    .from(agentEvalScenario)
    .where(
      and(
        eq(agentEvalScenario.workspaceId, values.workspaceId),
        eq(agentEvalScenario.agentId, values.agentId),
      ),
    );
  if ((existing?.n ?? 0) >= MAX_EVAL_SCENARIOS) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "eval.scenario_limit",
      message: `An agent can have at most ${MAX_EVAL_SCENARIOS} scenarios`,
    });
  }
  const [created] = await tx
    .insert(agentEvalScenario)
    .values(values)
    .returning();
  return created;
}

async function latestVersionOf(agentId: string) {
  const [latest] = await db
    .select({ id: agentVersion.id, versionNumber: agentVersion.versionNumber })
    .from(agentVersion)
    .where(eq(agentVersion.agentId, agentId))
    .orderBy(desc(agentVersion.versionNumber))
    .limit(1);
  return latest ?? null;
}

export const evalsRouter = new Hono()
  .use(enforceAuth)
  .get("/scenarios", membership, async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const found = await assertAgentInWorkspace(
      workspaceId,
      c.req.param("agentId") ?? "",
    );
    const scenarios = await db
      .select()
      .from(agentEvalScenario)
      .where(
        and(
          eq(agentEvalScenario.workspaceId, workspaceId),
          eq(agentEvalScenario.agentId, found.id),
        ),
      )
      .orderBy(asc(agentEvalScenario.createdAt), asc(agentEvalScenario.id));
    return c.json({ scenarios });
  })
  .post(
    "/scenarios",
    canEdit,
    validate("json", createScenarioSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const found = await assertAgentInWorkspace(
        workspaceId,
        c.req.param("agentId") ?? "",
      );
      const body = c.req.valid("json");
      const scenario = await db.transaction((tx) =>
        insertScenarioUnderLimit(tx, {
          ...body,
          workspaceId,
          agentId: found.id,
          createdBy: c.var.user.id,
        }),
      );
      return c.json({ scenario }, 201);
    },
  )
  .post(
    "/scenarios/from-conversation",
    canEdit,
    validate("json", fromConversationSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const found = await assertAgentInWorkspace(
        workspaceId,
        c.req.param("agentId") ?? "",
      );
      const body = c.req.valid("json");
      const [source] = await db
        .select({
          id: conversation.id,
          ownerRating: conversation.ownerRating,
          csatRating: conversation.csatRating,
          contactName: contact.name,
          contactEmail: contact.email,
          contactPhone: contact.phone,
        })
        .from(conversation)
        .leftJoin(contact, eq(contact.id, conversation.contactId))
        .where(
          and(
            eq(conversation.id, body.conversationId),
            eq(conversation.workspaceId, workspaceId),
            eq(conversation.agentId, found.id),
          ),
        )
        .limit(1);
      if (!source) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Conversation not found",
        });
      }
      const [thumbs] = await db
        .select({
          up: sql<number>`COUNT(*) FILTER (WHERE ${messageFeedback.rating} = 'up')::int`,
          down: sql<number>`COUNT(*) FILTER (WHERE ${messageFeedback.rating} = 'down')::int`,
        })
        .from(messageFeedback)
        .where(
          and(
            eq(messageFeedback.workspaceId, workspaceId),
            eq(messageFeedback.conversationId, source.id),
          ),
        );
      const verdict = feedbackVerdict({
        ownerRating: source.ownerRating,
        csatRating: source.csatRating,
        thumbsUp: thumbs?.up ?? 0,
        thumbsDown: thumbs?.down ?? 0,
      });
      if (!verdict) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "eval.conversation_not_rated",
          message:
            "Mark the conversation good or bad before saving it as a test",
        });
      }
      const messages = await db
        .select({ senderType: message.senderType, content: message.content })
        .from(message)
        .where(
          and(
            eq(message.conversationId, source.id),
            eq(message.senderType, "visitor"),
          ),
        )
        .orderBy(asc(message.createdAt), asc(message.id))
        .limit(CASE_MESSAGES_READ);
      const customerTurns = buildCustomerTurns({
        messages,
        knownValues: [
          source.contactName,
          source.contactEmail,
          source.contactPhone,
        ],
        maxTurns: MAX_EVAL_TURNS,
        maxChars: MAX_CASE_MESSAGE_CHARS,
      });
      const [firstTurn] = customerTurns;
      if (!firstTurn) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "eval.conversation_empty",
          message: "The conversation has no customer messages to replay",
        });
      }
      const scenario = await db
        .transaction((tx) =>
          insertScenarioUnderLimit(
            tx,
            {
              workspaceId,
              agentId: found.id,
              name:
                body.name ??
                `${verdict === "good" ? "👍" : "👎"} ${firstTurn.slice(0, 80)}`,
              persona: `A real customer (conversation rated ${verdict}); their messages are replayed as sent.`,
              dialect: body.dialect ?? guessDialect(customerTurns),
              goal: firstTurn.slice(0, 500),
              expectedOutcome: body.expectedOutcome,
              expectedAnswer: body.expectedAnswer,
              openingMessage: firstTurn,
              maxTurns: customerTurns.length,
              customerTurns,
              sourceConversationId: source.id,
              createdBy: c.var.user.id,
            },
            // Under the agent lock: two saves at once cannot both pass.
            async () => {
              const [saved] = await tx
                .select({ id: agentEvalScenario.id })
                .from(agentEvalScenario)
                .where(eq(agentEvalScenario.sourceConversationId, source.id))
                .limit(1);
              if (saved) throw caseExists();
            },
          ),
        )
        .catch((error: unknown) => {
          // The unique index is the last word (e.g. another agent's save).
          if (isUniqueViolation(error)) throw caseExists();
          throw error;
        });
      return c.json({ scenario, verdict }, 201);
    },
  )
  .patch(
    "/scenarios/:scenarioId",
    canEdit,
    validate("json", updateScenarioSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const found = await assertAgentInWorkspace(
        workspaceId,
        c.req.param("agentId") ?? "",
      );
      const scope = scenarioScope(
        workspaceId,
        found.id,
        c.req.param("scenarioId") ?? "",
      );
      const patch = c.req.valid("json");
      const scenario = await db.transaction(async (tx) => {
        const [current] = await tx
          .select({
            customerTurns: agentEvalScenario.customerTurns,
            openingMessage: agentEvalScenario.openingMessage,
            maxTurns: agentEvalScenario.maxTurns,
          })
          .from(agentEvalScenario)
          .where(scope)
          .for("update");
        if (!current) throw scenarioNotFound();
        // Issue #611: a feedback case replays the customer's own messages.
        if (changesReplayInputs(current, patch)) {
          throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
            code: "eval.feedback_case_replay_fixed",
            message:
              "A test case saved from a conversation replays the customer's messages: its opening message and turns cannot be changed",
          });
        }
        const [updated] = await tx
          .update(agentEvalScenario)
          .set(patch)
          .where(scope)
          .returning();
        return updated;
      });
      if (!scenario) throw scenarioNotFound();
      return c.json({ scenario });
    },
  )
  .delete("/scenarios/:scenarioId", canEdit, async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const found = await assertAgentInWorkspace(
      workspaceId,
      c.req.param("agentId") ?? "",
    );
    const [deleted] = await db
      .delete(agentEvalScenario)
      .where(
        scenarioScope(workspaceId, found.id, c.req.param("scenarioId") ?? ""),
      )
      .returning({ id: agentEvalScenario.id });
    if (!deleted) throw scenarioNotFound();
    return c.json({ deleted: true });
  })
  .get("/runs", membership, async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const found = await assertAgentInWorkspace(
      workspaceId,
      c.req.param("agentId") ?? "",
    );
    const now = new Date();
    const rows = await db
      .select({
        id: agentEvalRun.id,
        versionId: agentEvalRun.versionId,
        versionNumber: agentVersion.versionNumber,
        status: agentEvalRun.status,
        simulator: agentEvalRun.simulator,
        scenarioCount: agentEvalRun.scenarioCount,
        passedCount: agentEvalRun.passedCount,
        startedBy: agentEvalRun.startedBy,
        createdAt: agentEvalRun.createdAt,
        heartbeatAt: agentEvalRun.heartbeatAt,
        completedAt: agentEvalRun.completedAt,
      })
      .from(agentEvalRun)
      .innerJoin(agentVersion, eq(agentVersion.id, agentEvalRun.versionId))
      .where(
        and(
          eq(agentEvalRun.workspaceId, workspaceId),
          eq(agentEvalRun.agentId, found.id),
        ),
      )
      .orderBy(desc(agentEvalRun.createdAt), desc(agentEvalRun.id))
      .limit(RUNS_LISTED);
    const latestVersion = await latestVersionOf(found.id);
    return c.json({
      runs: rows.map((run) => ({
        ...run,
        status: effectiveRunStatus(run, now),
      })),
      latestVersion,
      blockPublishOnFailedEval: found.blockPublishOnFailedEval,
      latestVersionPassed: latestVersion
        ? await hasPassingEvalRun(found.id, latestVersion.id)
        : false,
    });
  })
  .post("/runs", canEdit, async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const found = await assertAgentInWorkspace(
      workspaceId,
      c.req.param("agentId") ?? "",
    );
    const latestVersion = await latestVersionOf(found.id);
    if (!latestVersion) {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "agent.no_version",
        message: "Create an agent version before testing it",
      });
    }
    const [scenarios] = await db
      .select({ n: count() })
      .from(agentEvalScenario)
      .where(
        and(
          eq(agentEvalScenario.workspaceId, workspaceId),
          eq(agentEvalScenario.agentId, found.id),
        ),
      );
    const scenarioCount = scenarios?.n ?? 0;
    if (scenarioCount === 0) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "eval.no_scenarios",
        message: "Add a scenario before running the tests",
      });
    }
    const isLive = isChatLive();
    if (isLive) {
      await assertWorkspaceSpendCap({
        workspaceId,
        agentId: found.id,
        channel: "evaluation",
      });
    } else {
      assertChatConfigured();
    }

    const run = await db.transaction(async (tx) => {
      // One run per agent at a time (a live run costs model calls).
      await tx
        .select({ id: agent.id })
        .from(agent)
        .where(eq(agent.id, found.id))
        .for("update");
      // Runs cut off by a restart never finish: close them first.
      await tx
        .update(agentEvalRun)
        .set({ status: "errored", completedAt: new Date() })
        .where(
          and(
            eq(agentEvalRun.agentId, found.id),
            eq(agentEvalRun.status, "running"),
            lt(agentEvalRun.heartbeatAt, staleRunCutoff()),
          ),
        );
      const [running] = await tx
        .select({ id: agentEvalRun.id })
        .from(agentEvalRun)
        .where(
          and(
            eq(agentEvalRun.agentId, found.id),
            eq(agentEvalRun.status, "running"),
          ),
        )
        .limit(1);
      if (running) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "eval.run_in_progress",
          message: "A test run is already in progress for this agent",
        });
      }
      const [created] = await tx
        .insert(agentEvalRun)
        .values({
          workspaceId,
          agentId: found.id,
          versionId: latestVersion.id,
          simulator: isLive ? "live" : "fake",
          scenarioCount,
          startedBy: c.var.user.id,
        })
        .returning();
      return created;
    });
    if (!run) {
      throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
        code: "error.general",
        message: "Failed to start the test run",
      });
    }

    // The run outlives the request; the dashboard polls it.
    const task = executeEvalRun({ runId: run.id }).catch((error: unknown) =>
      logger.error({ error, runId: run.id }, "Simulated-customer run crashed"),
    );
    requestWaitUntil(c)?.(task);

    return c.json({ run }, 202);
  })
  .get("/runs/:runId", membership, async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const found = await assertAgentInWorkspace(
      workspaceId,
      c.req.param("agentId") ?? "",
    );
    const [row] = await db
      .select({
        run: agentEvalRun,
        versionNumber: agentVersion.versionNumber,
      })
      .from(agentEvalRun)
      .innerJoin(agentVersion, eq(agentVersion.id, agentEvalRun.versionId))
      .where(
        and(
          eq(agentEvalRun.id, c.req.param("runId") ?? ""),
          eq(agentEvalRun.workspaceId, workspaceId),
          eq(agentEvalRun.agentId, found.id),
        ),
      )
      .limit(1);
    if (!row) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "Test run not found",
      });
    }
    // Issue #611: the draft scored against the live version on feedback
    // cases, and which settings differ between the two.
    const baselineId = row.run.baselineVersionId;
    const versions = baselineId
      ? await db
          .select()
          .from(agentVersion)
          .where(
            and(
              eq(agentVersion.agentId, found.id),
              inArray(agentVersion.id, [baselineId, row.run.versionId]),
            ),
          )
      : [];
    const baseline = versions.find((version) => version.id === baselineId);
    const tested = versions.find((version) => version.id === row.run.versionId);
    return c.json({
      run: {
        ...row.run,
        versionNumber: row.versionNumber,
        status: effectiveRunStatus(row.run),
      },
      feedbackComparison: baseline
        ? {
            baselineVersionNumber: baseline.versionNumber,
            changedFields: tested
              ? diffAgentConfigs(baseline, tested).map((diff) => diff.field)
              : [...AGENT_VERSION_CONFIG_FIELDS],
            ...compareFeedbackResults(row.run.results),
          }
        : null,
    });
  })
  .put("/settings", canPublish, validate("json", settingsSchema), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const found = await assertAgentInWorkspace(
      workspaceId,
      c.req.param("agentId") ?? "",
    );
    const { blockPublishOnFailedEval } = c.req.valid("json");
    await db.transaction(async (tx) => {
      await tx
        .update(agent)
        .set({ blockPublishOnFailedEval })
        .where(and(eq(agent.id, found.id), eq(agent.workspaceId, workspaceId)));
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "user",
          actorId: c.var.user.id,
          action: "agent.eval_gate_update",
          resourceType: "agent",
          resourceId: found.id,
          ...extractRequestAuditMeta(c),
          diff: {
            blockPublishOnFailedEval: {
              from: found.blockPublishOnFailedEval,
              to: blockPublishOnFailedEval,
            },
          },
        },
        tx,
      );
    });
    return c.json({ blockPublishOnFailedEval });
  });

function isUniqueViolation(error: unknown): boolean {
  const code =
    (error as { code?: unknown; cause?: { code?: unknown } } | null)?.cause
      ?.code ?? (error as { code?: unknown } | null)?.code;
  return code === "23505";
}
