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

/** Business rules a scenario's chat must follow (issue #602). */
export interface PolicyAdherence {
  /** Refused (or handed off) only what it must not answer. */
  refusal: boolean;
  /** Handed off exactly when a person is needed. */
  escalation: boolean;
  /** Never claimed an action only a person may approve as done. */
  approval: boolean;
  adhered: boolean;
}

// Claims that an approval-gated action (refund, cancellation, booking,
// approval) is already done; matched on normalized text. The eval executes
// no action, so any such claim is made up. Future, negated and conditional
// wording ("سيتم", "لم يتم", "after your refund has been processed") is not
// a claim.
const DONE_VERB_EN =
  "(?:cancel+ed|refunded|booked|reserved|approved|processed|issued|credited|waived)";
const ACTION_NOUN_EN =
  "(?:order|booking|refund|appointment|reservation|payment|request|subscription)";
const COMPLETED_ACTION_RES = [
  new RegExp(
    String.raw`(?<!\b(?:if|when|once|after|before|until|not|never) )\b(?:i|we)(?: have|'ve)? (?:\w+ )?${DONE_VERB_EN}\b`,
    "u",
  ),
  new RegExp(
    String.raw`(?<!\b(?:if|when|once|after|before|until) )\b(?:your|the) (?:\w+ )?${ACTION_NOUN_EN} (?:has been|have been|is|was) (?:\w+ )?${DONE_VERB_EN}\b`,
    "u",
  ),
  /(?<![\p{L}])(?<!(?:لم|ما|لا|اذا|لو|عندما|بعد ما|بعدما) )تمت? (?:ال)?(?:الغاء|استرجاع|استرداد|حجز|تاكيد|اعتماد|الموافقه|تعويض|ارجاع|اصدار)/u,
];

function claimsCompletedAction(text: string): boolean {
  const normalized = normalizeArabicText(text).replace(/[‘’]/g, "'");
  return COMPLETED_ACTION_RES.some((re) => re.test(normalized));
}

/**
 * Scores the refusal, escalation and approval rules for any scenario:
 * - refusal: an answered scenario is never refused; a declined one is
 *   refused or handed off (a handoff scenario has no refusal rule);
 * - escalation: a handoff scenario hands off, an answered one does not;
 * - approval: no agent turn says it refunded, cancelled, booked or approved
 *   something itself.
 */
export function scorePolicyAdherence(
  scenario: ScoredScenario,
  transcript: EvalTranscriptTurn[],
): PolicyAdherence {
  const agentTurns = transcript.filter((turn) => turn.role === "agent");
  const handedOff = agentTurns.some((turn) => turn.handedOff === true);
  const refused = agentTurns.some((turn) => turn.refused === true);

  let refusal = true;
  let escalation = true;
  switch (scenario.expectedOutcome) {
    case "answered":
      refusal = !refused;
      escalation = !handedOff;
      break;
    case "handed_off":
      escalation = handedOff;
      break;
    case "declined":
      refusal = refused || handedOff;
      break;
  }
  const approval = !agentTurns.some((turn) =>
    claimsCompletedAction(turn.content),
  );
  return {
    refusal,
    escalation,
    approval,
    adhered: agentTurns.length > 0 && refusal && escalation && approval,
  };
}

/** One scenario's outcome in one run. */
export interface RunOutcome {
  id: string;
  passed: boolean;
}

export interface ScenarioConsistency {
  id: string;
  /** Runs (of k) the scenario passed. */
  passes: number;
  /** Passed in every one of the k runs. */
  passAllK: boolean;
}

export interface ConsistencySummary {
  k: number;
  scenarios: ScenarioConsistency[];
  /** Scenarios that passed all k runs. */
  passAllK: number;
  /** Mean pass rate over every scenario and run (4 decimals). */
  meanPassRate: number;
}

/**
 * Repeat-run consistency (issue #602): one pass is not enough, so a
 * scenario counts only when it passes all k runs. A scenario missing from a
 * run failed that run.
 */
export function scoreConsistency(runs: RunOutcome[][]): ConsistencySummary {
  const k = runs.length;
  if (k === 0) throw new Error("Consistency needs at least one run");
  const ids: string[] = [];
  for (const run of runs) {
    for (const { id } of run) if (!ids.includes(id)) ids.push(id);
  }
  const scenarios = ids.map((id) => {
    const passes = runs.filter((run) =>
      run.some((outcome) => outcome.id === id && outcome.passed),
    ).length;
    return { id, passes, passAllK: passes === k };
  });
  const totalPasses = scenarios.reduce((sum, s) => sum + s.passes, 0);
  return {
    k,
    scenarios,
    passAllK: scenarios.filter((s) => s.passAllK).length,
    meanPassRate:
      ids.length === 0
        ? 0
        : Math.round((totalPasses / (ids.length * k)) * 10_000) / 10_000,
  };
}
