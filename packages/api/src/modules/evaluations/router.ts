import { Hono } from "hono";
import * as z from "zod";

import { and, asc, count, desc, eq, lt } from "@workspace/db";
import {
  agent,
  agentEvalRun,
  agentEvalScenario,
  agentVersion,
  EVAL_DIALECTS,
  EVAL_EXPECTED_OUTCOMES,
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
import { assertChatConfigured, isChatLive } from "../ai/provider";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import { assertAgentInWorkspace, requestWaitUntil } from "../chat/service";
import {
  effectiveRunStatus,
  executeEvalRun,
  hasPassingEvalRun,
  staleRunCutoff,
} from "./scenario-runner";

import type { Context, Next } from "hono";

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
      const scenario = await db.transaction(async (tx) => {
        // Two saves at once must not both pass the limit.
        await tx
          .select({ id: agent.id })
          .from(agent)
          .where(eq(agent.id, found.id))
          .for("update");
        const [existing] = await tx
          .select({ n: count() })
          .from(agentEvalScenario)
          .where(
            and(
              eq(agentEvalScenario.workspaceId, workspaceId),
              eq(agentEvalScenario.agentId, found.id),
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
          .values({
            ...body,
            workspaceId,
            agentId: found.id,
            createdBy: c.var.user.id,
          })
          .returning();
        return created;
      });
      return c.json({ scenario }, 201);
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
      const [scenario] = await db
        .update(agentEvalScenario)
        .set(c.req.valid("json"))
        .where(
          scenarioScope(workspaceId, found.id, c.req.param("scenarioId") ?? ""),
        )
        .returning();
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
    return c.json({
      run: {
        ...row.run,
        versionNumber: row.versionNumber,
        status: effectiveRunStatus(row.run),
      },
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
