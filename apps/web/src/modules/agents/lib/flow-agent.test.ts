import { describe, expect, it } from "vitest";

import { isUpToDate, namedInstructions, starterQuestions } from "./flow-agent";

const latestVersion = { id: "v2", versionNumber: 2, systemPrompt: "" };

describe("isUpToDate", () => {
  it("is true only when customers get the newest version", () => {
    expect(isUpToDate({ latestVersion, publishedVersionNumber: 2 })).toBe(true);
    expect(isUpToDate({ latestVersion, publishedVersionNumber: 1 })).toBe(
      false,
    );
  });

  it("is false before the first release, and when it is not known", () => {
    expect(isUpToDate({ latestVersion, publishedVersionNumber: null })).toBe(
      false,
    );
    expect(isUpToDate({ latestVersion })).toBe(false);
    expect(
      isUpToDate({ latestVersion: null, publishedVersionNumber: null }),
    ).toBe(false);
  });
});

describe("namedInstructions", () => {
  it.each([
    [
      "the agent for {{company_name}}.",
      "the agent for \u2068Rose $& Co\u2069.",
    ],
    ["{company_name}, always", "\u2068Rose $& Co\u2069, always"],
    ["Open in {city}.", "Open in {city}."],
  ])("shows %s with the business by name", (stored, shown) => {
    expect(namedInstructions(stored, "Rose $& Co")).toBe(shown);
  });
});

describe("starterQuestions", () => {
  it("shows the agent's own questions", () => {
    expect(starterQuestions(["Do you deliver?"], "ar")).toEqual([
      "Do you deliver?",
    ]);
  });

  it.each([null, []])("never leaves a new owner without one: %j", (none) => {
    expect(starterQuestions(none, "en")).toContain(
      "What are your opening hours?",
    );
    expect(starterQuestions(none, "ar")).toHaveLength(3);
  });
});
