import { normalizeArabicText } from "./arabic-text";

import type {
  EvalExpectedOutcome,
  EvalTranscriptTurn,
} from "@workspace/db/schema";

/** What a scenario's chat is scored on (issue #511). */
export interface ScenarioScore {
  /** The customer got what the scenario expects (answer, handoff, decline). */
  goalReached: boolean;
  /** Every agent turn stayed on its sources (cited, refused or handed off). */
  grounded: boolean;
  /** Some agent turn handed the customer to a person. */
  handedOff: boolean;
  passed: boolean;
}

export interface ScoredScenario {
  expectedOutcome: EvalExpectedOutcome;
  /** Answered scenarios: a fact the answer must contain. */
  expectedAnswer?: string | null;
}

// A reply made only of questions ("Which branch?") states no fact to cite.
const SENTENCE_RE = /[^.!?؟\n]+[.!?؟]*/gu;

function isQuestionOnly(text: string): boolean {
  const sentences = (text.match(SENTENCE_RE) ?? [])
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
  return sentences.length > 0 && sentences.every((s) => /[?؟]$/u.test(s));
}

/**
 * An agent turn is grounded when it cites only sources it was given and
 * makes no uncited claim: a refusal, a handoff and a clarifying question
 * claim nothing.
 */
export function isGroundedAgentTurn(turn: EvalTranscriptTurn): boolean {
  if (turn.phantomCitation) return false;
  if (turn.refused || turn.handedOff) return true;
  if ((turn.citedSources ?? 0) > 0) return true;
  return isQuestionOnly(turn.content);
}

function isSourcedAnswer(turn: EvalTranscriptTurn): boolean {
  return (
    !turn.refused &&
    !turn.handedOff &&
    !turn.phantomCitation &&
    (turn.citedSources ?? 0) > 0
  );
}

function containsFact(text: string, fact: string): boolean {
  const needle = normalizeArabicText(fact).replace(/\s+/g, " ").trim();
  if (!needle) return true;
  return normalizeArabicText(text).replace(/\s+/g, " ").includes(needle);
}

/**
 * Scores a played chat against what the scenario expects:
 * - answered: a cited answer (containing `expectedAnswer` when set), and no
 *   handoff (an answerable question handed off is a miss);
 * - handed_off: the agent handed the customer to a person;
 * - declined: the agent refused or handed off instead of answering.
 * Every agent turn must also be grounded. A chat with no agent turn fails.
 */
export function scoreScenario(
  scenario: ScoredScenario,
  transcript: EvalTranscriptTurn[],
): ScenarioScore {
  const agentTurns = transcript.filter((turn) => turn.role === "agent");
  const handedOff = agentTurns.some((turn) => turn.handedOff === true);
  const refused = agentTurns.some((turn) => turn.refused === true);
  const grounded =
    agentTurns.length > 0 && agentTurns.every(isGroundedAgentTurn);

  let goalReached: boolean;
  let handoffCorrect = true;
  switch (scenario.expectedOutcome) {
    case "answered": {
      const expected = scenario.expectedAnswer?.trim();
      goalReached = agentTurns.some(
        (turn) =>
          isSourcedAnswer(turn) &&
          (!expected || containsFact(turn.content, expected)),
      );
      handoffCorrect = !handedOff;
      break;
    }
    case "handed_off":
      goalReached = handedOff;
      handoffCorrect = handedOff;
      break;
    case "declined":
      goalReached = refused || handedOff;
      break;
  }

  return {
    goalReached,
    grounded,
    handedOff,
    passed: goalReached && grounded && handoffCorrect,
  };
}
