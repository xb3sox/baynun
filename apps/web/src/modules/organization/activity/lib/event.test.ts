import { describe, expect, it } from "vitest";

import { actionKeys, actorOf } from "./event";

const NOBODY = { name: null, onBehalfOf: null };

describe("actorOf", () => {
  it("names the person who did it", () => {
    expect(
      actorOf({ actor: { ...NOBODY, kind: "person", name: "Sara" } }),
    ).toEqual({ kind: "person", name: "Sara" });
  });

  it("calls someone whose account is gone a former teammate", () => {
    expect(actorOf({ actor: { ...NOBODY, kind: "person" } })).toEqual({
      kind: "words",
      key: "activity.formerTeammate",
    });
  });

  it("says when no person did it", () => {
    expect(actorOf({ actor: { ...NOBODY, kind: "system" } })).toEqual({
      kind: "words",
      key: "activity.automatic",
    });
  });

  it("says Baynun's staff did it, and in whose account", () => {
    expect(actorOf({ actor: { ...NOBODY, kind: "staff" } })).toEqual({
      kind: "words",
      key: "st.actorStaff",
    });
    expect(
      actorOf({ actor: { ...NOBODY, kind: "staff", onBehalfOf: "Sara" } }),
    ).toEqual({ kind: "words", key: "st.actorStaffFor", name: "Sara" });
  });
});

describe("actionKeys", () => {
  it("goes from the exact words to the part of the workspace", () => {
    expect(actionKeys("team.role_change")).toEqual([
      "activity.actions.team.role_change",
      "st.audit.team.role_change",
      "st.auditArea.team",
    ]);
  });
});
