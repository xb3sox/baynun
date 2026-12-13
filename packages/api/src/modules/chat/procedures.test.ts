import { describe, expect, it } from "vitest";

import {
  createProcedureTracker,
  procedureCallWindow,
  resolveStoredProcedure,
} from "./procedures";

import type {
  AgentProcedure,
  ConversationProcedureState,
} from "@workspace/db/schema";

const RETURNS: AgentProcedure = {
  id: "proc_returns",
  name: "Return request",
  trigger: "The customer wants to return an item",
  steps: [
    { instruction: "Ask for the order number" },
    { instruction: "Look up the order", toolId: "tool_lookup" },
    { instruction: "Confirm the return" },
  ],
};

const BOOKING: AgentProcedure = {
  id: "proc_booking",
  name: "Booking",
  trigger: "The customer wants to book a visit",
  steps: [{ instruction: "Ask for a day" }],
};

const TOOLS = [{ id: "tool_lookup", name: "order_lookup" }];
const NOW = new Date("2026-12-08T10:00:00.000Z");

function stored(
  patch: Partial<ConversationProcedureState> = {},
): ConversationProcedureState {
  return {
    procedureId: RETURNS.id,
    name: RETURNS.name,
    step: 1,
    stepCount: 3,
    status: "active",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...patch,
  };
}

function tracker(
  state: ConversationProcedureState | null = null,
  priorToolIds: string[] = [],
) {
  return createProcedureTracker({
    procedures: [RETURNS, BOOKING],
    stored: state,
    tools: TOOLS,
    priorToolIds,
    now: () => NOW,
  });
}

describe("procedure selection", () => {
  it("starts a matching procedure at step 1", () => {
    const turn = tracker();
    expect(turn.view().active).toBeNull();

    const result = turn.start(RETURNS.id);

    expect(result).toMatchObject({
      ok: true,
      status: "started",
      step: 1,
      stepCount: 3,
      instruction: "Ask for the order number",
    });
    expect(turn.result()).toEqual({
      changed: true,
      state: {
        procedureId: RETURNS.id,
        name: "Return request",
        step: 1,
        stepCount: 3,
        status: "active",
        updatedAt: NOW.toISOString(),
        stepSince: NOW.toISOString(),
      },
    });
  });

  it("picks at most one procedure per turn", () => {
    const turn = tracker();
    turn.start(RETURNS.id);

    expect(turn.start(BOOKING.id)).toEqual({
      ok: false,
      error: "procedure.one_per_turn",
    });
    // Starting the same one again is a no-op, not a restart.
    expect(turn.start(RETURNS.id)).toMatchObject({
      ok: true,
      status: "already_active",
      step: 1,
    });
    expect(turn.result().state?.procedureId).toBe(RETURNS.id);
  });

  it("refuses an unknown procedure id", () => {
    const turn = tracker();
    expect(turn.start("proc_missing")).toEqual({
      ok: false,
      error: "procedure.unknown",
    });
    expect(turn.result()).toEqual({ changed: false, state: null });
  });

  it("keeps following the stored procedure on the next turn", () => {
    const turn = tracker(stored({ step: 2 }));
    expect(turn.view().active).toMatchObject({
      id: RETURNS.id,
      step: 2,
      steps: [
        { number: 1, instruction: "Ask for the order number", toolName: null },
        {
          number: 2,
          instruction: "Look up the order",
          toolName: "order_lookup",
        },
        { number: 3, instruction: "Confirm the return", toolName: null },
      ],
    });
    expect(turn.start(RETURNS.id)).toMatchObject({
      status: "already_active",
      step: 2,
    });
    expect(turn.result().changed).toBe(false);
  });

  it("switches to another procedure when the customer changes topic", () => {
    const turn = tracker(stored({ step: 2 }));
    expect(turn.start(BOOKING.id)).toMatchObject({
      ok: true,
      status: "started",
      step: 1,
    });
    expect(turn.result().state).toMatchObject({
      procedureId: BOOKING.id,
      step: 1,
      stepCount: 1,
    });
  });

  it("does not switch once this turn already worked on a procedure", () => {
    const turn = tracker(stored());
    expect(turn.completeStep(1)).toMatchObject({ ok: true, step: 2 });
    expect(turn.start(BOOKING.id)).toEqual({
      ok: false,
      error: "procedure.one_per_turn",
    });
  });

  it("lists every procedure's trigger for the model", () => {
    expect(tracker().view().procedures).toEqual([
      {
        id: RETURNS.id,
        name: "Return request",
        trigger: "The customer wants to return an item",
      },
      {
        id: BOOKING.id,
        name: "Booking",
        trigger: "The customer wants to book a visit",
      },
    ]);
  });
});

describe("resolveStoredProcedure", () => {
  it("drops a procedure the active version no longer has", () => {
    expect(resolveStoredProcedure([BOOKING], stored())).toBeNull();
  });

  it("clamps the step when the procedure got shorter", () => {
    const shorter = { ...RETURNS, steps: RETURNS.steps.slice(0, 2) };
    expect(resolveStoredProcedure([shorter], stored({ step: 3 }))).toEqual(
      stored({ step: 2, stepCount: 2 }),
    );
  });

  it("follows a renamed procedure by id", () => {
    const renamed = { ...RETURNS, name: "Returns" };
    expect(resolveStoredProcedure([renamed], stored())?.name).toBe("Returns");
  });

  it("clears the stored state once its procedure is removed", () => {
    const turn = createProcedureTracker({
      procedures: [BOOKING],
      stored: stored(),
      tools: TOOLS,
      now: () => NOW,
    });
    expect(turn.view().active).toBeNull();
    expect(turn.result()).toEqual({ changed: true, state: null });
  });
});

describe("step progression", () => {
  it("moves through the steps in order and completes on the last one", () => {
    const turn = tracker(stored());

    expect(turn.completeStep(1)).toMatchObject({
      ok: true,
      status: "next",
      step: 2,
      instruction: "Look up the order",
      toolName: "order_lookup",
    });
    turn.recordToolCall({ toolId: "tool_lookup", status: "executed" });
    expect(turn.completeStep(2)).toMatchObject({ status: "next", step: 3 });
    expect(turn.completeStep(3)).toMatchObject({
      ok: true,
      status: "completed",
      step: 3,
    });
    expect(turn.result().state).toMatchObject({
      status: "completed",
      step: 3,
    });
    expect(turn.view().active).toBeNull();
  });

  it("never skips or repeats a step", () => {
    const turn = tracker(stored());
    expect(turn.completeStep(2)).toEqual({
      ok: false,
      error: "procedure.out_of_order",
      step: 1,
    });
    turn.completeStep(1);
    expect(turn.completeStep(1)).toEqual({
      ok: false,
      error: "procedure.out_of_order",
      step: 2,
    });
  });

  it("finishes a tool step only after its tool was called this turn", () => {
    const turn = tracker(stored({ step: 2 }));
    expect(turn.completeStep(2)).toEqual({
      ok: false,
      error: "procedure.tool_required",
      step: 2,
    });
    turn.recordToolCall({ toolId: "tool_lookup", status: "failed" });
    turn.recordToolCall({ toolId: "tool_other", status: "executed" });
    expect(turn.completeStep(2)).toMatchObject({ ok: false });
    expect(turn.result().changed).toBe(false);
  });

  it("counts a call waiting for approval as done", () => {
    const turn = tracker(stored({ step: 2 }));
    turn.recordToolCall({ toolId: "tool_lookup", status: "pending_approval" });
    expect(turn.completeStep(2)).toMatchObject({ ok: true, step: 3 });
  });

  it("treats a step whose tool is not available as a plain step", () => {
    const turn = createProcedureTracker({
      procedures: [RETURNS],
      stored: stored({ step: 2 }),
      tools: [],
      now: () => NOW,
    });
    expect(turn.view().active?.steps[1]?.toolName).toBeNull();
    expect(turn.completeStep(2)).toMatchObject({ ok: true, step: 3 });
  });

  it("refuses progress with no active procedure", () => {
    expect(tracker().completeStep(1)).toEqual({
      ok: false,
      error: "procedure.none_active",
    });
    expect(tracker(stored({ status: "completed" })).completeStep(3)).toEqual({
      ok: false,
      error: "procedure.none_active",
    });
  });

  it("finishes a tool step whose tool ran in an earlier turn", () => {
    // Turn N called the tool but ended (or was discarded) before the step
    // was reported: turn N+1 must not call it again.
    const turn = tracker(stored({ step: 2 }), ["tool_lookup"]);
    expect(turn.view().active?.currentToolCalled).toBe(true);
    expect(turn.completeStep(2)).toMatchObject({ ok: true, step: 3 });
    expect(turn.result().state).toMatchObject({
      step: 3,
      stepSince: NOW.toISOString(),
    });
  });

  it("tells the model a step's tool already ran when the step comes up", () => {
    const turn = tracker(stored(), ["tool_lookup"]);
    expect(turn.view().active?.currentToolCalled).toBe(false);
    expect(turn.completeStep(1)).toMatchObject({
      ok: true,
      step: 2,
      toolName: "order_lookup",
      toolCalled: true,
    });
    expect(turn.completeStep(2)).toMatchObject({ ok: true, step: 3 });
  });

  it("does not count earlier turns' calls for a new run", () => {
    const turn = tracker(stored({ step: 3, status: "completed" }), [
      "tool_lookup",
    ]);
    turn.start(RETURNS.id);
    expect(turn.completeStep(1)).toMatchObject({ step: 2, toolCalled: false });
    expect(turn.completeStep(2)).toEqual({
      ok: false,
      error: "procedure.tool_required",
      step: 2,
    });
  });

  it("starts a completed procedure over when it matches again", () => {
    const turn = tracker(stored({ step: 3, status: "completed" }));
    expect(turn.start(RETURNS.id)).toMatchObject({
      status: "started",
      step: 1,
    });
  });
});

describe("procedureCallWindow", () => {
  it("looks up the active procedure's step tools since its step's turn", () => {
    expect(
      procedureCallWindow({
        procedures: [RETURNS],
        stored: stored({ stepSince: "2026-12-07T09:00:00.000Z" }),
        tools: TOOLS,
      }),
    ).toEqual({
      since: new Date("2026-12-07T09:00:00.000Z"),
      toolIds: ["tool_lookup"],
    });
    // Older states without `stepSince` fall back to `updatedAt`.
    expect(
      procedureCallWindow({
        procedures: [RETURNS],
        stored: stored({ step: 2 }),
        tools: TOOLS,
      })?.since,
    ).toEqual(new Date("2026-12-01T00:00:00.000Z"));
  });

  it("looks up nothing without an active step tool ahead", () => {
    const window = (state: ConversationProcedureState | null, tools = TOOLS) =>
      procedureCallWindow({ procedures: [RETURNS], stored: state, tools });
    expect(window(null)).toBeNull();
    expect(window(stored({ status: "completed" }))).toBeNull();
    expect(window(stored({ step: 3 }))).toBeNull();
    expect(window(stored(), [])).toBeNull();
  });
});
