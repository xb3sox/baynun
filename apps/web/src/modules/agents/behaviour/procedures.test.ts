import { describe, expect, it } from "vitest";

import {
  moveStep,
  PROCEDURE_STEP_MAX_LENGTH,
  removeProcedure,
  toProcedureDraft,
  upsertProcedure,
  validateProcedureDraft,
} from "./procedures";

import type { SavedProcedure } from "./procedures";

const SAVED: SavedProcedure[] = [
  {
    id: "p1",
    name: "إرجاع منتج",
    trigger: "يريد العميل إرجاع منتج",
    steps: [
      { instruction: "اطلب رقم الطلب" },
      { instruction: "ابحث عن الطلب", toolId: "tool_lookup" },
    ],
  },
  {
    id: "p2",
    name: "Booking",
    trigger: "Wants to book",
    steps: [{ instruction: "Ask for a day", toolId: null }],
  },
];

const ENABLED = new Set(["tool_lookup"]);

describe("procedure drafts (issue #476)", () => {
  it("round-trips a saved procedure through the editor", () => {
    const draft = toProcedureDraft(SAVED[0]);
    expect(draft.steps.map((step) => step.toolId)).toEqual(["", "tool_lookup"]);
    expect(validateProcedureDraft(draft, ENABLED)).toEqual({
      ok: true,
      procedure: {
        id: "p1",
        name: "إرجاع منتج",
        trigger: "يريد العميل إرجاع منتج",
        steps: [
          { instruction: "اطلب رقم الطلب" },
          { instruction: "ابحث عن الطلب", toolId: "tool_lookup" },
        ],
      },
    });
  });

  it("starts a new procedure with one empty step and no id", () => {
    const draft = toProcedureDraft();
    expect(draft.id).toBeUndefined();
    expect(draft.steps).toHaveLength(1);
  });

  it("flags blank fields, missing steps and long steps", () => {
    const blank = validateProcedureDraft(
      { name: " ", trigger: "", steps: [] },
      ENABLED,
    );
    expect(blank).toEqual({
      ok: false,
      errors: {
        name: "required",
        trigger: "required",
        steps: [],
        noSteps: true,
      },
    });

    const long = validateProcedureDraft(
      {
        name: "Returns",
        trigger: "Wants to return",
        steps: [
          { key: 0, instruction: "Ask", toolId: "" },
          {
            key: 1,
            instruction: "x".repeat(PROCEDURE_STEP_MAX_LENGTH + 1),
            toolId: "",
          },
          { key: 2, instruction: "  ", toolId: "" },
        ],
      },
      ENABLED,
    );
    expect(long.ok).toBe(false);
    expect(!long.ok && long.errors.steps).toEqual([
      null,
      "tooLong",
      "required",
    ]);
  });

  it("flags a step whose action is off or deleted", () => {
    const result = validateProcedureDraft(
      toProcedureDraft(SAVED[0]),
      new Set(),
    );
    expect(!result.ok && result.errors.steps).toEqual([
      null,
      "toolUnavailable",
    ]);
  });

  it("adds, replaces and removes procedures in the saved list", () => {
    const added = upsertProcedure(SAVED, {
      name: "New",
      trigger: "Something new",
      steps: [{ instruction: "Do it" }],
    });
    expect(added.map((p) => p.id ?? "new")).toEqual(["p1", "p2", "new"]);
    // A null tool is dropped, not sent.
    expect(added[1]?.steps).toEqual([{ instruction: "Ask for a day" }]);

    const replaced = upsertProcedure(SAVED, {
      id: "p2",
      name: "Visits",
      trigger: "Wants to visit",
      steps: [{ instruction: "Ask for a day" }],
    });
    expect(replaced.map((p) => p.name)).toEqual(["إرجاع منتج", "Visits"]);

    expect(removeProcedure(SAVED, "p1").map((p) => p.id)).toEqual(["p2"]);
  });

  it("moves steps within bounds", () => {
    expect(moveStep(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveStep(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moveStep(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(moveStep(["a", "b"], 1, 1)).toEqual(["a", "b"]);
  });
});
