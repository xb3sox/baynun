import { tool } from "ai";
import * as z from "zod";

import type { ChatActionCall } from "./action-tools";
import type {
  AgentProcedure,
  ConversationProcedureState,
} from "@workspace/db/schema";
import type { ToolSet } from "ai";

/**
 * Procedures (issue #476): owner-written playbooks the agent follows step by
 * step. The model picks one by calling `StartProcedure` and reports each
 * finished step with `CompleteProcedureStep`; this module decides what those
 * calls may do (one procedure per turn, steps in order, a tool step only
 * after its tool ran, in this turn or an earlier one) and what the
 * conversation remembers. Pure: no db.
 *
 * Tool names are PascalCase: agent tool names are lowercase-only, so they
 * can never collide with these.
 */
export const PROCEDURE_START_TOOL = "StartProcedure";
export const PROCEDURE_STEP_TOOL = "CompleteProcedureStep";

/** Model steps a turn gets on top of the action budget for these calls. */
export const PROCEDURE_EXTRA_STEPS = 3;

/** An agent tool the chat turn offers (id to model-facing name). */
export interface ProcedureToolRef {
  id: string;
  name: string;
}

export interface ProcedureStepView {
  number: number;
  instruction: string;
  /** The tool this step uses, when the turn offers it. */
  toolName: string | null;
}

/** What the system prompt shows about procedures this turn. */
export interface ProcedureView {
  procedures: Array<{ id: string; name: string; trigger: string }>;
  active: {
    id: string;
    name: string;
    step: number;
    steps: ProcedureStepView[];
    /** The current step's tool already ran while the step was current. */
    currentToolCalled: boolean;
  } | null;
}

export type ProcedureError =
  | "procedure.unknown"
  | "procedure.one_per_turn"
  | "procedure.none_active"
  | "procedure.out_of_order"
  | "procedure.tool_required";

export type ProcedureResult =
  | {
      ok: true;
      status: "started" | "already_active" | "next" | "completed";
      procedureId: string;
      name: string;
      step: number;
      stepCount: number;
      /** The step to do now (absent once completed). */
      instruction?: string;
      toolName?: string | null;
      /** The step's tool already ran: report the step, do not call it again. */
      toolCalled?: boolean;
    }
  | { ok: false; error: ProcedureError; step?: number };

/** Tool calls that count as "the step's tool ran" (incl. queued for approval). */
const DONE_CALL_STATUSES: ReadonlySet<ChatActionCall["status"]> = new Set<
  ChatActionCall["status"]
>(["executed", "pending_approval"]);

/**
 * The stored state checked against the active version's procedures: null
 * when the procedure is gone; name and step count refreshed, the step
 * clamped when the procedure got shorter.
 */
export function resolveStoredProcedure(
  procedures: readonly AgentProcedure[],
  stored: ConversationProcedureState | null | undefined,
): ConversationProcedureState | null {
  if (!stored) return null;
  const procedure = procedures.find((p) => p.id === stored.procedureId);
  if (!procedure || procedure.steps.length === 0) return null;
  const stepCount = procedure.steps.length;
  return {
    ...stored,
    name: procedure.name,
    stepCount,
    step: Math.min(Math.max(1, stored.step), stepCount),
  };
}

/**
 * The earlier calls a turn must know about (issue #476): the active stored
 * procedure's step tools (current step on, offered this turn) called on
 * the conversation since `since`, the start of the turn its current step
 * became current. Null when there is nothing to look up.
 */
export function procedureCallWindow(input: {
  procedures: readonly AgentProcedure[];
  stored: ConversationProcedureState | null | undefined;
  tools: readonly ProcedureToolRef[];
}): { since: Date; toolIds: string[] } | null {
  const current = resolveStoredProcedure(input.procedures, input.stored);
  if (current?.status !== "active") return null;
  const procedure = input.procedures.find((p) => p.id === current.procedureId);
  const offered = new Set(input.tools.map((t) => t.id));
  const toolIds = (procedure?.steps ?? [])
    .slice(current.step - 1)
    .flatMap((step) =>
      step.toolId && offered.has(step.toolId) ? [step.toolId] : [],
    );
  const since = new Date(current.stepSince ?? current.updatedAt);
  if (toolIds.length === 0 || Number.isNaN(since.getTime())) return null;
  return { since, toolIds: [...new Set(toolIds)] };
}

/**
 * One chat turn's procedure state. `stored` is what the conversation
 * remembers; `tools` are the agent tools this turn offers; `priorToolIds`
 * are the tools of `procedureCallWindow` that ran in earlier turns (a turn
 * may end before the step is reported, or be discarded after the call).
 */
export function createProcedureTracker(input: {
  procedures: readonly AgentProcedure[];
  stored: ConversationProcedureState | null | undefined;
  tools: readonly ProcedureToolRef[];
  priorToolIds?: Iterable<string>;
  now?: () => Date;
}) {
  const now = input.now ?? (() => new Date());
  // Calls from this moment on belong to this turn (see `stepSince`).
  const turnStartedAt = now().toISOString();
  const toolNames = new Map(input.tools.map((t) => [t.id, t.name]));
  const initial = resolveStoredProcedure(input.procedures, input.stored);
  let state = initial;
  // The procedure this turn worked on (started or advanced): at most one.
  let pickedId: string | null = null;
  const calledToolIds = new Set<string>();
  // Earlier turns' calls count while this turn continues the stored
  // procedure (like this turn's calls, for any of its steps).
  const priorToolIds = new Set(
    initial?.status === "active" ? (input.priorToolIds ?? []) : [],
  );
  const toolRan = (toolId: string) =>
    calledToolIds.has(toolId) || priorToolIds.has(toolId);

  const find = (id: string) => input.procedures.find((p) => p.id === id);
  const toolNameOf = (toolId: string | null | undefined) =>
    toolId ? (toolNames.get(toolId) ?? null) : null;
  const activeState = () => (state?.status === "active" ? state : null);
  /** The step's offered tool already ran (in reach of this turn). */
  const stepToolCalled = (toolId: string | null | undefined) =>
    !!toolId && !!toolNameOf(toolId) && toolRan(toolId);

  const report = (
    status: "started" | "already_active" | "next" | "completed",
    current: ConversationProcedureState,
  ): ProcedureResult => {
    const step = find(current.procedureId)?.steps[current.step - 1];
    return {
      ok: true,
      status,
      procedureId: current.procedureId,
      name: current.name,
      step: current.step,
      stepCount: current.stepCount,
      ...(status === "completed"
        ? {}
        : {
            instruction: step?.instruction,
            toolName: toolNameOf(step?.toolId),
            toolCalled: stepToolCalled(step?.toolId),
          }),
    };
  };

  // Every update moves the step (or the procedure): it became current in
  // this turn.
  const update = (next: ConversationProcedureState) => {
    state = {
      ...next,
      updatedAt: now().toISOString(),
      stepSince: turnStartedAt,
    };
    return state;
  };

  return {
    view(): ProcedureView {
      const active = activeState();
      const procedure = active ? find(active.procedureId) : undefined;
      return {
        procedures: input.procedures.map(({ id, name, trigger }) => ({
          id,
          name,
          trigger,
        })),
        active:
          active && procedure
            ? {
                id: procedure.id,
                name: procedure.name,
                step: active.step,
                steps: procedure.steps.map((step, index) => ({
                  number: index + 1,
                  instruction: step.instruction,
                  toolName: toolNameOf(step.toolId),
                })),
                currentToolCalled: stepToolCalled(
                  procedure.steps[active.step - 1]?.toolId,
                ),
              }
            : null,
      };
    },

    /** Selection: the model says the conversation matches `procedureId`. */
    start(procedureId: string): ProcedureResult {
      const procedure = find(procedureId);
      if (!procedure || procedure.steps.length === 0) {
        return { ok: false, error: "procedure.unknown" };
      }
      if (pickedId && pickedId !== procedureId) {
        return { ok: false, error: "procedure.one_per_turn" };
      }
      const active = activeState();
      if (active?.procedureId === procedureId) {
        pickedId = procedureId;
        return report("already_active", active);
      }
      pickedId = procedureId;
      // A new run: earlier turns' calls were for the stored one.
      priorToolIds.clear();
      return report(
        "started",
        update({
          procedureId,
          name: procedure.name,
          step: 1,
          stepCount: procedure.steps.length,
          status: "active",
          updatedAt: "",
        }),
      );
    },

    /** Progression: the model finished `step` of the active procedure. */
    completeStep(step: number): ProcedureResult {
      const active = activeState();
      const procedure = active ? find(active.procedureId) : undefined;
      if (!active || !procedure) {
        return { ok: false, error: "procedure.none_active" };
      }
      if (step !== active.step) {
        return {
          ok: false,
          error: "procedure.out_of_order",
          step: active.step,
        };
      }
      const toolId = procedure.steps[active.step - 1]?.toolId;
      if (toolNameOf(toolId) && !stepToolCalled(toolId)) {
        return {
          ok: false,
          error: "procedure.tool_required",
          step: active.step,
        };
      }
      pickedId = active.procedureId;
      if (active.step >= active.stepCount) {
        return report("completed", update({ ...active, status: "completed" }));
      }
      return report("next", update({ ...active, step: active.step + 1 }));
    },

    /** Every agent tool call of the turn (through the approval gate). */
    recordToolCall(call: { toolId: string; status: ChatActionCall["status"] }) {
      if (DONE_CALL_STATUSES.has(call.status)) calledToolIds.add(call.toolId);
    },

    /** What to store on the conversation; `changed: false` stores nothing. */
    result(): { changed: boolean; state: ConversationProcedureState | null } {
      return {
        changed:
          stateKey(state) !== stateKey(input.stored ?? null) ||
          state !== initial,
        state,
      };
    },
  };
}

export type ProcedureTracker = ReturnType<typeof createProcedureTracker>;

function stateKey(state: ConversationProcedureState | null): string {
  if (!state) return "";
  return JSON.stringify([
    state.procedureId,
    state.name,
    state.step,
    state.stepCount,
    state.status,
  ]);
}

/**
 * The two procedure tools for a turn, or none when the agent has no
 * procedures. Results go back to the model as short JSON.
 */
export function buildProcedureToolSet(tracker: ProcedureTracker): ToolSet {
  const procedures = tracker.view().procedures;
  if (procedures.length === 0) return {};
  const ids = procedures.map((p) => p.id) as [string, ...string[]];
  return {
    [PROCEDURE_START_TOOL]: tool({
      description:
        "Start following a procedure when the customer's request matches its trigger. Call it before doing the procedure's first step. Only one procedure per reply.",
      inputSchema: z.object({
        procedureId: z.enum(ids).describe("The id of the matching procedure"),
      }),
      execute: async ({ procedureId }) =>
        toModelResult(tracker.start(procedureId)),
    }),
    [PROCEDURE_STEP_TOOL]: tool({
      description:
        "Report that you finished the current step of the active procedure. Steps go in order; a step that names a tool is finished only after that tool was called.",
      inputSchema: z.object({
        step: z.number().int().min(1).describe("The step number you finished"),
      }),
      execute: async ({ step }) => toModelResult(tracker.completeStep(step)),
    }),
  };
}

function toModelResult(result: ProcedureResult): string {
  if (!result.ok) return JSON.stringify(result);
  const base = {
    status: result.status,
    procedure: result.name,
    stepCount: result.stepCount,
  };
  return JSON.stringify(
    result.status === "completed"
      ? base
      : {
          ...base,
          currentStep: result.step,
          instruction: result.instruction,
          ...(result.toolName ? { tool: result.toolName } : {}),
          ...(result.toolName && result.toolCalled
            ? { toolAlreadyCalled: true }
            : {}),
        },
  );
}
