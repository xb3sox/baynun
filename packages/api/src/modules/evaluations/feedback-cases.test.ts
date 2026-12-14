import { describe, expect, it } from "vitest";

import {
  buildCustomerTurns,
  changesReplayInputs,
  compareFeedbackResults,
  createReplaySimulator,
  feedbackVerdict,
  guessDialect,
  isFeedbackCase,
  redactPersonalData,
  toStoredFeedbackResult,
} from "./feedback-cases";
import { createScriptedCustomerSimulator, runScenario } from "./scenario-play";

import type { AgentResponder, EvalScenarioInput } from "./scenario-play";
import type { EvalScenarioResult } from "@workspace/db/schema";

const noSignals = {
  ownerRating: null,
  csatRating: null,
  thumbsUp: 0,
  thumbsDown: 0,
};

const feedbackCase = (
  overrides: Partial<EvalScenarioInput> = {},
): EvalScenarioInput => ({
  id: "case-1",
  name: "Refund window",
  persona: "A real customer",
  dialect: "english",
  goal: "How long do I have to return an item?",
  expectedOutcome: "answered",
  expectedAnswer: "14 days",
  openingMessage: "How long do I have to return an item?",
  maxTurns: 2,
  customerTurns: ["How long do I have to return an item?", "Even on sale?"],
  ...overrides,
});

const answering =
  (text: string): AgentResponder =>
  async () => ({
    content: text,
    refused: false,
    handedOff: false,
    citedSources: 1,
    phantomCitation: false,
  });

describe("feedbackVerdict (issue #611)", () => {
  it("is null when nobody rated the conversation", () => {
    expect(feedbackVerdict(noSignals)).toBeNull();
  });

  it("lets the owner's mark win over the customer's", () => {
    expect(
      feedbackVerdict({ ...noSignals, ownerRating: "down", csatRating: "up" }),
    ).toBe("bad");
    expect(
      feedbackVerdict({ ...noSignals, ownerRating: "up", thumbsDown: 3 }),
    ).toBe("good");
  });

  it("uses CSAT, then thumbs (one thumbs-down makes it bad)", () => {
    expect(
      feedbackVerdict({ ...noSignals, csatRating: "up", thumbsDown: 1 }),
    ).toBe("good");
    expect(feedbackVerdict({ ...noSignals, thumbsUp: 2, thumbsDown: 1 })).toBe(
      "bad",
    );
    expect(feedbackVerdict({ ...noSignals, thumbsUp: 1 })).toBe("good");
  });
});

describe("redactPersonalData (issue #611)", () => {
  it("removes contact patterns and the contact's own known values", () => {
    expect(
      redactPersonalData(
        "I'm Sara Al-Qahtani, reach me at sara@example.com or +966 50 123 4567",
        ["Sara Al-Qahtani", "sara@example.com", "+966501234567"],
      ),
    ).toBe("I'm •••, reach me at ••• or •••");
  });

  it("removes each name part on its own, in Arabic too, but not inside words", () => {
    expect(
      redactPersonalData("انا نورة، نورة العتيبي. Sarah's order", [
        "نورة العتيبي",
        "Sara",
      ]),
    ).toBe("انا •••، •••. Sarah's order");
  });

  it("ignores known values too short to be safe to remove", () => {
    expect(redactPersonalData("Al asked about AL-1", ["Al"])).toBe(
      "Al asked about AL-1",
    );
  });
});

describe("buildCustomerTurns (issue #611)", () => {
  it("keeps only the customer's messages, redacted, capped and in order", () => {
    const turns = buildCustomerTurns({
      messages: [
        { senderType: "visitor", content: "Hi, I'm Omar" },
        { senderType: "agent", content: "Hello Omar!" },
        { senderType: "visitor", content: "   " },
        { senderType: "note", content: "VIP" },
        { senderType: "visitor", content: "Call 0501234567" },
        { senderType: "visitor", content: "x".repeat(20) },
        { senderType: "visitor", content: "dropped: over maxTurns" },
      ],
      knownValues: ["Omar", null],
      maxTurns: 3,
      maxChars: 10,
    });
    expect(turns).toEqual(["Hi, I'm ••", "Call •••", "x".repeat(10)]);
  });
});

describe("guessDialect", () => {
  it("labels Arabic cases Saudi and the rest English", () => {
    expect(guessDialect(["Hello", "متى تفتحون؟"])).toBe("saudi");
    expect(guessDialect(["Hello"])).toBe("english");
  });
});

describe("feedback cases replay and compare (issue #611)", () => {
  it("replays the real customer's messages in order, then stops", async () => {
    const seen: string[] = [];
    const result = await runScenario({
      scenario: feedbackCase({ maxTurns: 6 }),
      simulator: createReplaySimulator(createScriptedCustomerSimulator()),
      respond: async (turn) => {
        seen.push(turn.message);
        return answering("You have 14 days [1].")(turn);
      },
    });
    expect(seen).toEqual([
      "How long do I have to return an item?",
      "Even on sale?",
    ]);
    expect(result.passed).toBe(true);
  });

  it("leaves simulated scenarios to the fallback simulator", async () => {
    const simulator = createReplaySimulator(createScriptedCustomerSimulator());
    const scenario = feedbackCase({ customerTurns: null });
    expect(isFeedbackCase(scenario)).toBe(false);
    expect(await simulator.nextMessage({ scenario, transcript: [] })).toBe(
      scenario.openingMessage,
    );
  });

  it("scores a candidate prompt against the current one on the same cases", async () => {
    const simulator = createReplaySimulator(createScriptedCustomerSimulator());
    const current = answering("You have 14 days to return it [1].");
    const candidate = answering("Returns are accepted [1].");
    const cases = [
      feedbackCase(),
      feedbackCase({
        id: "case-2",
        name: "Fixed one",
        expectedAnswer: "accepted",
      }),
    ];
    const results = [];
    for (const scenario of cases) {
      const result = await runScenario({
        scenario,
        simulator,
        respond: candidate,
      });
      const baseline = await runScenario({
        scenario,
        simulator,
        respond: current,
      });
      results.push({ ...result, baseline: { passed: baseline.passed } });
    }
    expect(compareFeedbackResults(results)).toEqual({
      cases: 2,
      errored: 0,
      candidatePassed: 1,
      baselinePassed: 1,
      regressions: ["Refund window"],
      fixes: ["Fixed one"],
    });
  });

  it("compares only results played on both versions, without errors", () => {
    const base = {
      scenarioId: "s",
      dialect: "english",
      expectedOutcome: "declined",
      goalReached: true,
      grounded: true,
      handedOff: false,
      passed: true,
      transcript: [],
    } satisfies Omit<EvalScenarioResult, "name">;
    expect(
      compareFeedbackResults([
        { ...base, name: "Simulated" },
        // A provider failure on the live side is no fix by the draft.
        {
          ...base,
          name: "Live errored",
          baseline: { passed: false, error: "The chat could not be played" },
        },
        {
          ...base,
          name: "Draft errored",
          passed: false,
          error: "The chat could not be played",
          baseline: { passed: true },
        },
      ]),
    ).toEqual({
      cases: 0,
      errored: 2,
      candidatePassed: 0,
      baselinePassed: 0,
      regressions: [],
      fixes: [],
    });
  });
});

describe("stored feedback results and edits (issue #611)", () => {
  it("keeps scores under a neutral label, with no chat or customer words", () => {
    const stored = toStoredFeedbackResult({
      scenarioId: "abcdefgh12345",
      name: "👎 Hi, I'm Sara from Riyadh",
      dialect: "english",
      expectedOutcome: "answered",
      goalReached: false,
      grounded: true,
      handedOff: false,
      passed: false,
      transcript: [{ role: "customer", content: "Hi, I'm Sara" }],
      baseline: { passed: true },
    });
    expect(stored).toMatchObject({
      name: "Feedback case abcdefgh",
      transcript: [],
      passed: false,
      baseline: { passed: true },
    });
    expect(JSON.stringify(stored)).not.toContain("Sara");
  });

  it("refuses edits a replay would never play, and only those", () => {
    const saved = feedbackCase();
    expect(
      changesReplayInputs(saved, { openingMessage: "Something else" }),
    ).toBe(true);
    expect(changesReplayInputs(saved, { maxTurns: 6 })).toBe(true);
    expect(
      changesReplayInputs(saved, {
        openingMessage: saved.openingMessage,
        maxTurns: saved.maxTurns,
      }),
    ).toBe(false);
    expect(changesReplayInputs(saved, {})).toBe(false);
    expect(
      changesReplayInputs(feedbackCase({ customerTurns: null }), {
        openingMessage: "Simulated scenarios stay editable",
      }),
    ).toBe(false);
  });
});
