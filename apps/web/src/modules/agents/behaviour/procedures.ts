import * as z from "zod";

/**
 * Procedures (issue #476): step-by-step playbooks the agent follows when a
 * conversation matches their trigger. They are saved on a new agent
 * version, so they go live when the agent is published. Limits mirror
 * packages/api agents/procedures.ts.
 */
export const PROCEDURES_MAX = 10;
export const PROCEDURE_STEPS_MAX = 10;
export const PROCEDURE_NAME_MAX_LENGTH = 100;
export const PROCEDURE_TRIGGER_MAX_LENGTH = 300;
export const PROCEDURE_STEP_MAX_LENGTH = 300;

export const savedProcedureSchema = z.object({
  id: z.string(),
  name: z.string(),
  trigger: z.string(),
  steps: z.array(
    z.object({ instruction: z.string(), toolId: z.string().nullish() }),
  ),
});

export type SavedProcedure = z.infer<typeof savedProcedureSchema>;

/** What PATCH /agents/:id accepts per procedure (no id: a new one). */
export interface ProcedurePayload {
  id?: string;
  name: string;
  trigger: string;
  steps: Array<{ instruction: string; toolId?: string }>;
}

export interface ProcedureStepDraft {
  /** Stable React key while steps are added, moved and removed. */
  key: number;
  instruction: string;
  /** Empty: the step uses no action. */
  toolId: string;
}

export interface ProcedureDraft {
  id?: string;
  name: string;
  trigger: string;
  steps: ProcedureStepDraft[];
}

export type TextError = "required" | "tooLong";
export type StepError = TextError | "toolUnavailable";

export interface ProcedureDraftErrors {
  name?: TextError;
  trigger?: TextError;
  /** One entry per step, in order. */
  steps: (StepError | null)[];
  noSteps?: boolean;
}

export type ProcedureDraftResult =
  | { ok: true; procedure: ProcedurePayload }
  | { ok: false; errors: ProcedureDraftErrors };

/** A saved procedure to edit, or an empty one with a first step. */
export function toProcedureDraft(saved?: SavedProcedure): ProcedureDraft {
  if (!saved) {
    return {
      name: "",
      trigger: "",
      steps: [{ key: 0, instruction: "", toolId: "" }],
    };
  }
  return {
    id: saved.id,
    name: saved.name,
    trigger: saved.trigger,
    steps: saved.steps.map((step, key) => ({
      key,
      instruction: step.instruction,
      toolId: step.toolId ?? "",
    })),
  };
}

/**
 * Trims and checks the draft like the API does; a step's action must be one
 * of `enabledToolIds` (the agent's enabled actions).
 */
export function validateProcedureDraft(
  draft: ProcedureDraft,
  enabledToolIds: ReadonlySet<string>,
): ProcedureDraftResult {
  const name = draft.name.trim();
  const trigger = draft.trigger.trim();
  const errors: ProcedureDraftErrors = {
    name: textError(name, PROCEDURE_NAME_MAX_LENGTH),
    trigger: textError(trigger, PROCEDURE_TRIGGER_MAX_LENGTH),
    steps: draft.steps.map(
      (step): StepError | null =>
        textError(step.instruction.trim(), PROCEDURE_STEP_MAX_LENGTH) ??
        (step.toolId && !enabledToolIds.has(step.toolId)
          ? "toolUnavailable"
          : null),
    ),
    noSteps: draft.steps.length === 0 || undefined,
  };
  const hasErrors =
    !!errors.name ||
    !!errors.trigger ||
    !!errors.noSteps ||
    errors.steps.some(Boolean) ||
    draft.steps.length > PROCEDURE_STEPS_MAX;
  if (hasErrors) return { ok: false, errors };
  return {
    ok: true,
    procedure: {
      ...(draft.id ? { id: draft.id } : {}),
      name,
      trigger,
      steps: draft.steps.map((step) => ({
        instruction: step.instruction.trim(),
        ...(step.toolId ? { toolId: step.toolId } : {}),
      })),
    },
  };
}

/** The list to save with `procedure` added (new) or replaced (same id). */
export function upsertProcedure(
  saved: readonly SavedProcedure[],
  procedure: ProcedurePayload,
): ProcedurePayload[] {
  const list = saved.map(toPayload);
  if (!procedure.id) return [...list, procedure];
  return list.map((item) => (item.id === procedure.id ? procedure : item));
}

/** The list to save without the procedure `id`. */
export function removeProcedure(
  saved: readonly SavedProcedure[],
  id: string,
): ProcedurePayload[] {
  return saved.filter((item) => item.id !== id).map(toPayload);
}

/** Moves the step at `index` one place up (-1) or down (+1). */
export function moveStep<T>(steps: readonly T[], index: number, by: -1 | 1) {
  const target = index + by;
  if (target < 0 || target >= steps.length) return [...steps];
  const next = [...steps];
  const [moved] = next.splice(index, 1);
  if (moved !== undefined) next.splice(target, 0, moved);
  return next;
}

function toPayload(saved: SavedProcedure): ProcedurePayload {
  return {
    id: saved.id,
    name: saved.name,
    trigger: saved.trigger,
    steps: saved.steps.map((step) => ({
      instruction: step.instruction,
      ...(step.toolId ? { toolId: step.toolId } : {}),
    })),
  };
}

function textError(value: string, max: number): TextError | undefined {
  if (!value) return "required";
  if (value.length > max) return "tooLong";
  return undefined;
}
