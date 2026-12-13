import * as z from "zod";

import { generateId } from "@workspace/shared/utils";

import type { AgentProcedure } from "@workspace/db/schema";

/**
 * Procedures an owner writes for an agent (issue #476). Saved on a new
 * agent version, so they go live on publish like the instructions. Limits
 * are mirrored by the dashboard editor and kept small: every trigger and
 * the active procedure's steps go into the system prompt, which public chat
 * caps at PUBLIC_PROMPT_TOKEN_BUDGET.
 */
export const PROCEDURES_MAX = 10;
export const PROCEDURE_STEPS_MAX = 10;
export const PROCEDURE_NAME_MAX_LENGTH = 100;
export const PROCEDURE_TRIGGER_MAX_LENGTH = 300;
export const PROCEDURE_STEP_MAX_LENGTH = 300;

const PROCEDURE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const procedureStepSchema = z.object({
  instruction: z.string().trim().min(1).max(PROCEDURE_STEP_MAX_LENGTH),
  /** One of the agent's enabled tools; null or absent for a plain step. */
  toolId: z.string().trim().min(1).max(64).nullish(),
});

export const agentProcedureSchema = z.object({
  /** Kept across edits; a new procedure gets one from the server. */
  id: z.string().regex(PROCEDURE_ID_PATTERN).optional(),
  name: z.string().trim().min(1).max(PROCEDURE_NAME_MAX_LENGTH),
  trigger: z.string().trim().min(1).max(PROCEDURE_TRIGGER_MAX_LENGTH),
  steps: z.array(procedureStepSchema).min(1).max(PROCEDURE_STEPS_MAX),
});

/** The whole list replaces the saved one (create, edit and delete alike). */
export const agentProceduresSchema = z
  .array(agentProcedureSchema)
  .max(PROCEDURES_MAX)
  .refine(
    (list) => {
      const ids = list.flatMap((p) => (p.id ? [p.id] : []));
      return new Set(ids).size === ids.length;
    },
    { message: "Procedure ids must be unique" },
  );

export type AgentProceduresInput = z.infer<typeof agentProceduresSchema>;

/** Stored shape: every procedure has an id, steps without a tool drop it. */
export function normalizeProcedures(
  input: AgentProceduresInput,
): AgentProcedure[] {
  return input.map((procedure) => ({
    id: procedure.id ?? generateId(),
    name: procedure.name,
    trigger: procedure.trigger,
    steps: procedure.steps.map((step) =>
      step.toolId
        ? { instruction: step.instruction, toolId: step.toolId }
        : { instruction: step.instruction },
    ),
  }));
}

/**
 * Tool ids the procedures newly name that are not in `enabledToolIds`. A
 * tool the same procedure already named in `previous` (the latest saved
 * version) is not checked again: turning an action off or deleting it never
 * blocks editing or deleting the procedures (chat treats such a step as a
 * plain one until it is fixed).
 */
export function findUnavailableProcedureTools(
  procedures: readonly AgentProcedure[],
  enabledToolIds: ReadonlySet<string>,
  previous: readonly AgentProcedure[] = [],
): string[] {
  const kept = new Map(
    previous.map((procedure) => [
      procedure.id,
      new Set(procedure.steps.map((step) => step.toolId)),
    ]),
  );
  const missing = procedures.flatMap((procedure) =>
    procedure.steps.flatMap((step) =>
      step.toolId &&
      !enabledToolIds.has(step.toolId) &&
      !kept.get(procedure.id)?.has(step.toolId)
        ? [step.toolId]
        : [],
    ),
  );
  return [...new Set(missing)];
}
