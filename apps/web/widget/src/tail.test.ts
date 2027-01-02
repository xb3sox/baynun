import { describe, expect, it } from "vitest";

import { canVote, closedTextOf, showsClosed } from "./tail";

const CLOSED = "We open at 9 am.";
const visitor = { id: "v", role: "user", text: "Hi" };
const answer = { id: "a", role: "assistant", text: "Within 14 days." };
const team = { id: "h", role: "human", text: "Hello" };
const said = { id: "c", role: "assistant", text: `${CLOSED}\n` };

describe("opening hours", () => {
  it("takes the business's words only while it is closed", () => {
    const outOfHoursMessage = ` ${CLOSED} `;
    expect(closedTextOf({ isOpen: false, outOfHoursMessage })).toBe(CLOSED);
    expect(closedTextOf({ isOpen: true, outOfHoursMessage })).toBe("");
    expect(closedTextOf({ outOfHoursMessage })).toBe("");
    expect(closedTextOf({ isOpen: false })).toBe("");
    expect(closedTextOf(null)).toBe("");
    expect(closedTextOf(undefined)).toBe("");
  });

  it("shows the line until the latest answer says the same", () => {
    expect(showsClosed(CLOSED, [], "ai")).toBe(true);
    expect(showsClosed(CLOSED, [visitor, answer], "ai")).toBe(true);
    expect(showsClosed(CLOSED, [visitor, said], "ai")).toBe(false);
    // The visitor's next question does not bring it back by itself.
    expect(showsClosed(CLOSED, [visitor, said, visitor], "ai")).toBe(false);
    expect(showsClosed(CLOSED, [said, visitor, answer], "ai")).toBe(true);
  });

  it("leaves once a person is asked for: the line above says who answers", () => {
    expect(showsClosed(CLOSED, [visitor, answer], "waiting")).toBe(false);
    expect(showsClosed(CLOSED, [visitor, team], "human")).toBe(false);
    expect(showsClosed(CLOSED, [visitor, answer], "resolved")).toBe(false);
  });

  it("shows nothing for a business without hours", () => {
    expect(showsClosed("", [visitor], "ai")).toBe(false);
  });
});

describe("vote on an answer", () => {
  const state = {
    handling: "ai",
    busy: false,
    hasChoices: false,
    closedText: "",
  } as const;

  it("asks about the newest message when it is a stored AI answer", () => {
    expect(canVote(answer, state)).toBe(true);
    expect(canVote(undefined, state)).toBe(false);
    expect(canVote(visitor, state)).toBe(false);
    expect(canVote(team, state)).toBe(false);
    // The stream's own copy has no id on the server yet.
    expect(canVote({ ...answer, id: undefined }, state)).toBe(false);
  });

  it("does not ask while a turn runs, after a handoff or under choices", () => {
    expect(canVote(answer, { ...state, busy: true })).toBe(false);
    expect(canVote(answer, { ...state, hasChoices: true })).toBe(false);
    for (const handling of ["waiting", "human", "resolved"] as const) {
      expect(canVote(answer, { ...state, handling })).toBe(false);
    }
  });

  it("does not ask about the closing hours", () => {
    expect(canVote(said, { ...state, closedText: CLOSED })).toBe(false);
    expect(canVote(answer, { ...state, closedText: CLOSED })).toBe(true);
  });
});
