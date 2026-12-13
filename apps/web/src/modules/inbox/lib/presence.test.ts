import { describe, expect, it } from "vitest";

import {
  applyPresenceEvent,
  joinNames,
  parsePresenceEvent,
  PRESENCE_TTL_MS,
  presenceFromSnapshot,
  presenceIn,
  TYPING_TTL_MS,
} from "./presence";

import type { PresenceEvent, PresenceMap } from "./presence";

const event = (
  userId: string,
  state: PresenceEvent["state"],
  conversationId = "c1",
): PresenceEvent => ({ conversationId, userId, name: userId, state });

const apply = (events: PresenceEvent[], now = 0) =>
  events.reduce<PresenceMap>(
    (map, next) => applyPresenceEvent(map, next, now),
    new Map(),
  );

describe("inbox presence (#517)", () => {
  it("lists who else views or types in a conversation, never oneself", () => {
    const map = apply([
      event("Sara", "viewing"),
      event("Ali", "typing"),
      event("Me", "typing"),
      event("Omar", "viewing", "c2"),
    ]);
    expect(presenceIn(map, "c1", "Me", 1_000)).toEqual({
      viewing: ["Sara"],
      typing: ["Ali"],
    });
    expect(presenceIn(map, "c2", "Me", 1_000)).toEqual({
      viewing: ["Omar"],
      typing: [],
    });
  });

  it("drops a viewer who left, and one not heard from in time", () => {
    const map = apply([event("Sara", "viewing"), event("Ali", "viewing")]);
    const left = applyPresenceEvent(map, event("Sara", "left"), 10);
    expect(presenceIn(left, "c1", undefined, 10).viewing).toEqual(["Ali"]);
    expect(presenceIn(left, "c1", undefined, PRESENCE_TTL_MS).viewing).toEqual(
      [],
    );
  });

  it("turns typing back into viewing once the typist pauses", () => {
    const map = apply([event("Ali", "typing")]);
    expect(presenceIn(map, "c1", undefined, TYPING_TTL_MS - 1)).toEqual({
      viewing: [],
      typing: ["Ali"],
    });
    expect(presenceIn(map, "c1", undefined, TYPING_TTL_MS)).toEqual({
      viewing: ["Ali"],
      typing: [],
    });
  });

  it("starts from the stream's snapshot, ageing entries by the server's clock", () => {
    const data = JSON.stringify({
      entries: [
        { ...event("Sara", "viewing"), ageMs: 1_000 },
        { ...event("Old", "viewing"), ageMs: PRESENCE_TTL_MS },
      ],
    });
    const map = presenceFromSnapshot(data, 50_000);
    expect(presenceIn(map, "c1", undefined, 50_000).viewing).toEqual(["Sara"]);
    expect(presenceFromSnapshot("not json", 0).size).toBe(0);
  });

  it("ignores events that are not presence events", () => {
    expect(parsePresenceEvent(JSON.stringify(event("Sara", "typing")))).toEqual(
      event("Sara", "typing"),
    );
    expect(parsePresenceEvent("{}")).toBeNull();
    expect(parsePresenceEvent("nope")).toBeNull();
    expect(
      parsePresenceEvent(
        JSON.stringify({ ...event("Sara", "typing"), state: "x" }),
      ),
    ).toBeNull();
  });

  it("joins names in the UI language", () => {
    expect(joinNames(["Sara", "Ali"], "en")).toBe("Sara and Ali");
    expect(joinNames(["سارة", "علي"], "ar")).toBe("سارة وعلي");
  });
});
