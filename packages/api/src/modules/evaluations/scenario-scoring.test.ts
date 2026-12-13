import { describe, expect, it } from "vitest";

import { isGroundedAgentTurn, scoreScenario } from "./scenario-scoring";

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
