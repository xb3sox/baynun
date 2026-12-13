import { describe, expect, it } from "vitest";

import { AGENT_TABS, correctionDraft } from "./playground";

describe("AGENT_TABS", () => {
  it("lists the agent tabs in workspace order, Test first", () => {
    expect(AGENT_TABS).toEqual([
      "test",
      "knowledge",
      "behaviour",
      "flows",
      "actions",
      "evals",
      "deploy",
      "releases",
      "settings",
    ]);
  });
});

describe("correctionDraft", () => {
  const messages = [
    { role: "user", text: "  What are your hours?  " },
    { role: "assistant", text: "We open at 9." },
    { role: "user", text: "Do you deliver?" },
    { role: "assistant", text: " Yes, everywhere. " },
  ] as const;

  it("pairs an answer with the question asked just before it", () => {
    expect(correctionDraft(messages, 3)).toEqual({
      name: "Do you deliver?",
      question: "Do you deliver?",
      answer: "Yes, everywhere.",
    });
    expect(correctionDraft(messages, 1).question).toBe("What are your hours?");
  });

  it("leaves the question empty when no question came before", () => {
    expect(correctionDraft([{ role: "assistant", text: "Hello" }], 0)).toEqual({
      name: "",
      question: "",
      answer: "Hello",
    });
  });

  it("keeps the source name within the name limit", () => {
    const long = "q".repeat(500);
    const draft = correctionDraft(
      [
        { role: "user", text: long },
        { role: "assistant", text: "a" },
      ],
      1,
    );
    expect(draft.question).toBe(long);
    expect(draft.name.length).toBeLessThanOrEqual(80);
  });
});
