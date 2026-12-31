import { describe, expect, it } from "vitest";

import { freshHandoffs, parseAlertsSetting } from "./handoff-alerts";

const row = (
  id: string,
  type: "escalation" | "lead" | "system" = "escalation",
  readAt: string | null = null,
  title = "A conversation needs a person",
) => ({ id, type, title, readAt });

describe("freshHandoffs", () => {
  it("stays quiet on the first load so old handoffs do not ring", () => {
    const { fresh, seen } = freshHandoffs(null, [row("a"), row("b")]);
    expect(fresh).toEqual([]);
    expect([...seen].sort()).toEqual(["a", "b"]);
  });

  it("returns unread handoffs that were not seen before", () => {
    const { fresh, seen } = freshHandoffs(new Set(["a"]), [
      row("a"),
      row("b"),
      row("c", "lead"),
      row("d", "escalation", "2026-01-01T00:00:00Z"),
    ]);
    expect(fresh.map((item) => item.id)).toEqual(["b"]);
    expect(seen.has("b")).toBe(true);
    expect(seen.has("c")).toBe(true);
  });

  it("rings for a conversation on this teammate, not for other notices", () => {
    const { fresh } = freshHandoffs(new Set<string>(), [
      row("a", "system", null, "A conversation was assigned to you"),
      row("b", "system", null, "A customer wrote in a conversation you handle"),
      row("c", "system", null, "SLA breached"),
    ]);
    expect(fresh.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("does not ring twice for the same handoff", () => {
    const first = freshHandoffs(new Set<string>(), [row("a")]);
    const second = freshHandoffs(first.seen, [row("a")]);
    expect(first.fresh).toHaveLength(1);
    expect(second.fresh).toHaveLength(0);
  });
});

describe("parseAlertsSetting", () => {
  it("is off unless the user turned it on", () => {
    expect(parseAlertsSetting(null)).toBe(false);
    expect(parseAlertsSetting("garbage")).toBe(false);
    expect(parseAlertsSetting("off")).toBe(false);
    expect(parseAlertsSetting("on")).toBe(true);
  });
});
