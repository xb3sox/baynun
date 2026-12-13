import { describe, expect, it } from "vitest";

import {
  ACTION_TYPES,
  blankAction,
  blankCondition,
  canSave,
  CONDITION_TYPES,
  isActionComplete,
  isConditionComplete,
  notApplied,
  parseTextValues,
  skipReasonOf,
  toggleValue,
} from "./automation";

describe("inbox automation drafts", () => {
  it("starts every condition and action blank, of its own type", () => {
    for (const type of CONDITION_TYPES) {
      expect(blankCondition(type).type).toBe(type);
    }
    for (const type of ACTION_TYPES) {
      expect(blankAction(type).type).toBe(type);
    }
  });

  it("needs a value in each multi-choice condition", () => {
    expect(isConditionComplete(blankCondition("channel"))).toBe(false);
    expect(
      isConditionComplete({ type: "channel", channels: ["whatsapp"] }),
    ).toBe(true);
    expect(isConditionComplete(blankCondition("label"))).toBe(false);
    expect(isConditionComplete(blankCondition("priority"))).toBe(false);
    expect(isConditionComplete(blankCondition("text_contains"))).toBe(false);
    expect(isConditionComplete(blankCondition("business_hours"))).toBe(true);
  });

  it("needs a target for the actions that name one", () => {
    expect(isActionComplete(blankAction("assign_team"))).toBe(false);
    expect(isActionComplete({ type: "assign_team", teamId: "t1" })).toBe(true);
    expect(isActionComplete(blankAction("assign_user"))).toBe(false);
    expect(isActionComplete(blankAction("add_label"))).toBe(false);
    expect(isActionComplete(blankAction("send_canned_reply"))).toBe(false);
    expect(isActionComplete(blankAction("set_priority"))).toBe(true);
    expect(isActionComplete(blankAction("resolve"))).toBe(true);
    expect(isActionComplete(blankAction("handoff"))).toBe(true);
  });

  it("saves only a named draft with complete actions and conditions", () => {
    const resolve = blankAction("resolve");
    expect(canSave({ name: " ", conditions: [], actions: [resolve] })).toBe(
      false,
    );
    expect(canSave({ name: "Close", conditions: [], actions: [] })).toBe(false);
    expect(canSave({ name: "Close", conditions: [], actions: [resolve] })).toBe(
      true,
    );
    expect(
      canSave({
        name: "Close",
        conditions: [blankCondition("label")],
        actions: [resolve],
      }),
    ).toBe(false);
    expect(
      canSave({
        name: "Close",
        conditions: [],
        actions: Array.from({ length: 11 }, () => resolve),
      }),
    ).toBe(false);
  });

  it("splits text-contains words on Latin and Arabic commas and lines", () => {
    expect(parseTextValues("refund, استرجاع، \n  invoice ,,refund")).toEqual([
      "refund",
      "استرجاع",
      "invoice",
    ]);
    expect(parseTextValues("  ")).toEqual([]);
    expect(
      parseTextValues(Array.from({ length: 30 }, (_, i) => `w${i}`).join(",")),
    ).toHaveLength(20);
    expect(parseTextValues("x".repeat(150))[0]).toHaveLength(100);
  });

  it("toggles one value of a multi-choice condition", () => {
    expect(toggleValue(["widget"], "whatsapp")).toEqual(["widget", "whatsapp"]);
    expect(toggleValue(["widget", "whatsapp"], "widget")).toEqual(["whatsapp"]);
  });
});

describe("inbox automation results", () => {
  it("maps skip codes to reasons, unknown ones to other", () => {
    expect(skipReasonOf("whatsapp.outside_service_window")).toBe(
      "windowClosed",
    );
    expect(skipReasonOf("automation.team_not_found")).toBe("teamGone");
    expect(skipReasonOf("conversation.not_human_handled")).toBe(
      "notHumanHandled",
    );
    expect(skipReasonOf("something.else")).toBe("other");
    expect(skipReasonOf(undefined)).toBe("other");
  });

  it("lists only the actions that did not apply", () => {
    expect(
      notApplied([
        { type: "resolve", outcome: "applied" },
        { type: "add_label", outcome: "unchanged" },
        { type: "assign_team", outcome: "skipped", code: "x" },
        { type: "handoff", outcome: "failed" },
      ]).map((r) => r.type),
    ).toEqual(["assign_team", "handoff"]);
  });
});
