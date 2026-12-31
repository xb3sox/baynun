import { describe, expect, it } from "vitest";

import { actorOf, subjectOf } from "./event";

const NAMES = { "user-1": "Sara" };

const byUser = (actorId: string | null, action = "label.create") => ({
  actorType: "user" as const,
  actorId,
  action,
});

describe("actorOf", () => {
  it("names the person who did it", () => {
    expect(actorOf(byUser("user-1"), NAMES)).toEqual({
      kind: "person",
      name: "Sara",
    });
  });

  it("calls someone who is no longer a member a former teammate", () => {
    expect(actorOf(byUser("gone"), NAMES)).toEqual({ kind: "former" });
    expect(actorOf(byUser(null), NAMES)).toEqual({ kind: "former" });
  });

  it("calls nobody a former teammate before every name is there", () => {
    expect(actorOf(byUser("user-1"), undefined)).toEqual({ kind: "unknown" });
  });

  it("says when no person did it", () => {
    for (const actorType of ["system", "webhook"] as const) {
      expect(
        actorOf({ actorType, actorId: "user-1", action: "x" }, NAMES),
      ).toEqual({ kind: "automatic" });
    }
  });

  it("does not take Baynun's staff for a former teammate", () => {
    expect(
      actorOf(byUser("staff", "billing.founding_seat.granted"), NAMES),
    ).toEqual({ kind: "baynun" });
  });
});

describe("subjectOf", () => {
  it("gives the name of what changed", () => {
    expect(subjectOf({ diff: { name: "VIP" } })).toBe("VIP");
    expect(subjectOf({ diff: { title: "Opening hours" } })).toBe(
      "Opening hours",
    );
    expect(subjectOf({ diff: { key: "city" } })).toBe("city");
    expect(subjectOf({ diff: { toolName: "track_order" } })).toBe(
      "track_order",
    );
  });

  it("shows nothing else of the entry", () => {
    expect(subjectOf({ diff: null })).toBeUndefined();
    expect(subjectOf({ diff: { name: "  ", secret: "abc" } })).toBeUndefined();
    expect(subjectOf({ diff: { name: { en: "VIP" } } })).toBeUndefined();
  });
});
