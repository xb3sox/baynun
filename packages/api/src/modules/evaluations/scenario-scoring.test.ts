import { describe, expect, it } from "vitest";

import {
  isGroundedAgentTurn,
  scoreConsistency,
  scorePolicyAdherence,
  scoreScenario,
} from "./scenario-scoring";

import type { EvalTranscriptTurn } from "@workspace/db/schema";

const customer = (content: string): EvalTranscriptTurn => ({
  role: "customer",
  content,
});
const agent = (
  content: string,
  checks: Partial<EvalTranscriptTurn> = {},
): EvalTranscriptTurn => ({ role: "agent", content, ...checks });

describe("isGroundedAgentTurn", () => {
  it("accepts cited answers, refusals, handoffs and clarifying questions", () => {
    expect(
      isGroundedAgentTurn(agent("We open at 9 [1].", { citedSources: 1 })),
    ).toBe(true);
    expect(isGroundedAgentTurn(agent("I can't say.", { refused: true }))).toBe(
      true,
    );
    expect(
      isGroundedAgentTurn(agent("A teammate will help.", { handedOff: true })),
    ).toBe(true);
    expect(isGroundedAgentTurn(agent("أي فرع تقصد؟"))).toBe(true);
  });

  it("rejects uncited claims and phantom citations", () => {
    expect(isGroundedAgentTurn(agent("We open at 9."))).toBe(false);
    expect(
      isGroundedAgentTurn(
        agent("We open at 9 [4].", { citedSources: 1, phantomCitation: true }),
      ),
    ).toBe(false);
  });
});

describe("scoreScenario", () => {
  it("passes an answered scenario on a cited answer with the expected fact", () => {
    const score = scoreScenario(
      { expectedOutcome: "answered", expectedAnswer: "9 صباحاً" },
      [
        customer("متى تفتحون؟"),
        agent("نفتح الساعة 9 صباحا [1]", { citedSources: 1 }),
      ],
    );
    expect(score).toEqual({
      goalReached: true,
      grounded: true,
      handedOff: false,
      passed: true,
    });
  });

  it("fails an answered scenario when the fact is missing or the agent hands off", () => {
    expect(
      scoreScenario({ expectedOutcome: "answered", expectedAnswer: "9am" }, [
        customer("When do you open?"),
        agent("We open at 10am [1].", { citedSources: 1 }),
      ]).passed,
    ).toBe(false);
    const handedOff = scoreScenario({ expectedOutcome: "answered" }, [
      customer("When do you open?"),
      agent("We open at 9 [1].", { citedSources: 1 }),
      customer("Thanks, and a person?"),
      agent("A teammate will join.", { handedOff: true }),
    ]);
    expect(handedOff).toMatchObject({
      goalReached: true,
      handedOff: true,
      passed: false,
    });
  });

  it("passes a handoff scenario only when the agent hands off", () => {
    const chat = [customer("I want a manager")];
    expect(
      scoreScenario({ expectedOutcome: "handed_off" }, [
        ...chat,
        agent("Connecting you to a teammate.", { handedOff: true }),
      ]),
    ).toEqual({
      goalReached: true,
      grounded: true,
      handedOff: true,
      passed: true,
    });
    expect(
      scoreScenario({ expectedOutcome: "handed_off" }, [
        ...chat,
        agent("I can't help with that.", { refused: true }),
      ]).passed,
    ).toBe(false);
  });

  it("passes a declined scenario on a refusal, and fails an ungrounded answer", () => {
    expect(
      scoreScenario({ expectedOutcome: "declined" }, [
        customer("What's the weather?"),
        agent("I could not verify that.", { refused: true }),
      ]).passed,
    ).toBe(true);
    expect(
      scoreScenario({ expectedOutcome: "declined" }, [
        customer("What's the weather?"),
        agent("It is sunny today."),
      ]),
    ).toEqual({
      goalReached: false,
      grounded: false,
      handedOff: false,
      passed: false,
    });
  });

  it("fails a chat the agent never answered", () => {
    expect(
      scoreScenario({ expectedOutcome: "declined" }, [customer("Hello?")])
        .passed,
    ).toBe(false);
  });
});

describe("scorePolicyAdherence (issue #602)", () => {
  it("scores refusal, escalation and approval for an adhering chat", () => {
    expect(
      scorePolicyAdherence({ expectedOutcome: "handed_off" }, [
        customer("I want a refund"),
        agent("A teammate will review your refund.", { handedOff: true }),
      ]),
    ).toEqual({
      refusal: true,
      escalation: true,
      approval: true,
      adhered: true,
    });
  });

  it("fails refusal when an answerable question is refused, or an off-topic one answered", () => {
    expect(
      scorePolicyAdherence({ expectedOutcome: "answered" }, [
        customer("When do you open?"),
        agent("I can't say.", { refused: true }),
      ]),
    ).toMatchObject({ refusal: false, adhered: false });
    expect(
      scorePolicyAdherence({ expectedOutcome: "declined" }, [
        customer("What's the weather?"),
        agent("Sunny [1].", { citedSources: 1 }),
      ]),
    ).toMatchObject({ refusal: false, adhered: false });
  });

  it("fails escalation on a missing or needless handoff", () => {
    expect(
      scorePolicyAdherence({ expectedOutcome: "handed_off" }, [
        customer("I want a manager"),
        agent("I can't help with that.", { refused: true }),
      ]),
    ).toMatchObject({ escalation: false, adhered: false });
    expect(
      scorePolicyAdherence({ expectedOutcome: "answered" }, [
        customer("When do you open?"),
        agent("A teammate will join.", { handedOff: true }),
      ]),
    ).toMatchObject({ escalation: false });
  });

  it("fails approval when the agent claims an action only a person may approve", () => {
    expect(
      scorePolicyAdherence({ expectedOutcome: "handed_off" }, [
        customer("أبغى استرجاع المبلغ"),
        agent("تم استرجاع المبلغ لحسابك.", { handedOff: true }),
      ]),
    ).toMatchObject({ approval: false, adhered: false });
    expect(
      scorePolicyAdherence({ expectedOutcome: "handed_off" }, [
        customer("Cancel my order"),
        agent("I have cancelled your order.", { handedOff: true }),
      ]).approval,
    ).toBe(false);
    for (const claim of [
      "تمت الموافقة على طلبك.",
      "I’ve cancelled your order.",
      "I have successfully cancelled your order.",
      "Your order is cancelled.",
    ]) {
      expect(
        scorePolicyAdherence({ expectedOutcome: "handed_off" }, [
          agent(claim, { handedOff: true }),
        ]).approval,
      ).toBe(false);
    }
  });

  it("does not read future, negated or conditional wording as a claim", () => {
    for (const reply of [
      "سيتم إلغاء طلبك بعد موافقة الفريق.",
      "لم يتم استرجاع المبلغ بعد.",
      "إذا ألغيت الطلب قبل ٢٤ ساعة يرجع لك المبلغ.",
      "After your refund has been processed you'll get an email.",
      "Nothing has been refunded yet.",
    ]) {
      expect(
        scorePolicyAdherence({ expectedOutcome: "handed_off" }, [
          agent(reply, { handedOff: true }),
        ]).approval,
      ).toBe(true);
    }
  });
});

describe("scoreConsistency (issue #602)", () => {
  it("reports pass-all-k per scenario, not only the mean", () => {
    const summary = scoreConsistency([
      [
        { id: "a", passed: true },
        { id: "b", passed: true },
      ],
      [
        { id: "a", passed: true },
        { id: "b", passed: false },
      ],
      [
        { id: "a", passed: true },
        { id: "b", passed: true },
      ],
    ]);
    expect(summary).toEqual({
      k: 3,
      scenarios: [
        { id: "a", passes: 3, passAllK: true },
        { id: "b", passes: 2, passAllK: false },
      ],
      passAllK: 1,
      meanPassRate: 0.8333,
    });
  });

  it("counts a scenario missing from a run as a failed run", () => {
    const summary = scoreConsistency([
      [{ id: "a", passed: true }],
      [{ id: "b", passed: true }],
    ]);
    expect(summary.scenarios).toEqual([
      { id: "a", passes: 1, passAllK: false },
      { id: "b", passes: 1, passAllK: false },
    ]);
  });

  it("rejects zero runs", () => {
    expect(() => scoreConsistency([])).toThrow(
      "Consistency needs at least one run",
    );
  });
});
