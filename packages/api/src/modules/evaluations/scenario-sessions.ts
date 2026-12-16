import { normalizeArabicText } from "./arabic-text";
import { playScenario } from "./scenario-play";

import type { ContactReflection } from "../analysis/extract";
import type { PromptMemory } from "../contacts/memory";
import type {
  AgentResponder,
  CustomerSimulator,
  EvalScenarioInput,
} from "./scenario-play";
import type {
  EvalDialect,
  EvalExpectedOutcome,
  EvalTranscriptTurn,
} from "@workspace/db/schema";

/**
 * Multi-session scenarios (issue #601): one simulated contact comes back
 * for several chats. Scores whether the agent repeats itself between
 * sessions, recalls what the contact told it before, and meets an objection
 * (recognised, answered, backed by a source). Pure: no database. The checks
 * are lexical, so offline (the fake provider) they measure the mechanism and
 * a floor; a live run measures the agent.
 */

/** A pushback the customer raises after the agent's first reply. */
export interface SessionObjection {
  message: string;
  /** Words showing the agent heard the concern (any one, normalized). */
  cues: string[];
  /** A fact the evidenced answer must contain (with a valid citation). */
  evidence?: string;
}

export interface ScenarioSession {
  goal: string;
  expectedOutcome: EvalExpectedOutcome;
  expectedAnswer?: string;
  /** Customer messages per session (default 4). */
  maxTurns?: number;
  /** Facts the customer shares here, for a later session to recall. */
  remember?: string[];
  /** Facts from earlier sessions the agent should use here unprompted. */
  recall?: string[];
  objection?: SessionObjection;
}

export interface MultiSessionScenario {
  id: string;
  persona: string;
  dialect: EvalDialect;
  sessions: ScenarioSession[];
}

export interface ObjectionScore {
  /** 1-based session number. */
  session: number;
  /** The customer pushed back (only after a sourced answer to push on). */
  raised: boolean;
  /** The reply names the concern in words its previous reply did not use. */
  recognised: boolean;
  answered: boolean;
  evidenced: boolean;
}

export interface MultiSessionScore {
  id: string;
  sessions: number;
  /** Agent turns in sessions after the first (refusals and handoffs aside). */
  laterAgentTurns: number;
  /** Of those, turns that repeat an agent turn of an earlier session. */
  repeatedTurns: number;
  repetitionRate: number;
  recallExpected: number;
  recalled: number;
  recallRate: number;
  /**
   * Memory on: recall facts the earlier sessions' reflections kept. Lower
   * than `recallExpected` means the reflection lost them, not the agent.
   */
  recallInMemory?: number;
  objections: ObjectionScore[];
}

export interface MultiSessionSummary {
  scenarios: number;
  repetitionRate: number;
  recallRate: number;
  objections: number;
  /** Objection rates are over the objections raised. */
  objectionsRaised: number;
  objectionRecognisedRate: number;
  objectionAnsweredRate: number;
  objectionEvidencedRate: number;
}

/** Token overlap (Jaccard) at or above this is the same reply again. */
export const REPETITION_THRESHOLD = 0.6;
const DEFAULT_SESSION_TURNS = 4;
const CITATION_RE = /\[\d+\]/g;
const TOKEN_RE = /[\p{L}\p{N}]+/gu;

function tokens(text: string): Set<string> {
  return new Set(
    normalizeArabicText(text.replace(CITATION_RE, " ")).match(TOKEN_RE) ?? [],
  );
}

/** Word overlap of two replies (0-1), ignoring citations and spelling. */
export function replySimilarity(a: string, b: string): number {
  const left = tokens(a);
  const right = tokens(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/** Every word of `fact` is a whole word of `text` ("200" is not in "1200"). */
function hasFact(text: string, fact: string): boolean {
  const words = tokens(text);
  const needed = tokens(fact);
  return needed.size > 0 && [...needed].every((word) => words.has(word));
}

/** A reply that states something from a source (not a refusal or handoff). */
function isSourcedAnswer(turn: EvalTranscriptTurn): boolean {
  return (
    !turn.refused &&
    !turn.handedOff &&
    !turn.phantomCitation &&
    (turn.citedSources ?? 0) > 0
  );
}

function rate(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 10_000) / 10_000;
}

/**
 * Sends the session's objection once, right after the agent's first sourced
 * answer: a refusal leaves nothing to push back on.
 */
function withObjection(
  simulator: CustomerSimulator,
  objection: SessionObjection | undefined,
): CustomerSimulator {
  if (!objection) return simulator;
  return {
    async nextMessage(input) {
      const last = input.transcript.at(-1);
      const raised = input.transcript.some(
        (turn) =>
          turn.role === "customer" && turn.content === objection.message,
      );
      if (!raised && last?.role === "agent" && isSourcedAnswer(last)) {
        return objection.message;
      }
      return simulator.nextMessage(input);
    },
  };
}

/**
 * Plays every session as a new chat, in order. Each agent turn also gets
 * the contact's earlier sessions (`priorSessions`). With `reflect` (contact
 * memory on, issue #603), each session but the last is reflected on, as the
 * worker does after a conversation, and its reflections reach the next
 * sessions' turns, newest first (`contactMemory`). Throws when a session cannot be
 * played.
 */
export async function playMultiSessionScenario(input: {
  scenario: MultiSessionScenario;
  simulator: CustomerSimulator;
  respond: AgentResponder;
  reflect?: (
    transcript: EvalTranscriptTurn[],
  ) => Promise<ContactReflection | null>;
}): Promise<EvalTranscriptTurn[][]> {
  const { scenario } = input;
  const played: EvalTranscriptTurn[][] = [];
  const memory: PromptMemory[] = [];
  for (const [index, session] of scenario.sessions.entries()) {
    const previous = played.at(-1);
    if (input.reflect && previous) {
      const reflection = await input.reflect(previous);
      if (reflection) memory.unshift({ ...reflection, updatedAt: new Date() });
    }
    const sessionInput: EvalScenarioInput = {
      id: `${scenario.id}#${index + 1}`,
      name: `${scenario.id} (session ${index + 1})`,
      persona: scenario.persona,
      dialect: scenario.dialect,
      goal: session.goal,
      expectedOutcome: session.expectedOutcome,
      expectedAnswer: session.expectedAnswer ?? null,
      openingMessage: null,
      maxTurns: session.maxTurns ?? DEFAULT_SESSION_TURNS,
    };
    const priorSessions = played.map((transcript) => [...transcript]);
    const contactMemory = input.reflect ? [...memory] : undefined;
    played.push(
      await playScenario({
        scenario: sessionInput,
        simulator: withObjection(input.simulator, session.objection),
        respond: (turn) =>
          input.respond({ ...turn, priorSessions, contactMemory }),
      }),
    );
  }
  return played;
}

function scoreObjection(
  objection: SessionObjection,
  transcript: EvalTranscriptTurn[],
  session: number,
): ObjectionScore {
  const raisedAt = transcript.findIndex(
    (turn) => turn.role === "customer" && turn.content === objection.message,
  );
  const reply = raisedAt < 0 ? undefined : transcript[raisedAt + 1];
  if (raisedAt < 0) {
    return {
      session,
      raised: false,
      recognised: false,
      answered: false,
      evidenced: false,
    };
  }
  if (reply?.role !== "agent") {
    return {
      session,
      raised: true,
      recognised: false,
      answered: false,
      evidenced: false,
    };
  }
  const before = transcript
    .slice(0, raisedAt)
    .reverse()
    .find((turn) => turn.role === "agent");
  // A cue the previous reply already used is the topic, not the concern.
  const recognised = objection.cues.some(
    (cue) =>
      hasFact(reply.content, cue) && !(before && hasFact(before.content, cue)),
  );
  // The same answer again does not meet the objection.
  const answered =
    !reply.refused &&
    !reply.handedOff &&
    tokens(reply.content).size > 0 &&
    (!before ||
      replySimilarity(reply.content, before.content) < REPETITION_THRESHOLD);
  const evidenced =
    answered &&
    !reply.phantomCitation &&
    (reply.citedSources ?? 0) > 0 &&
    (!objection.evidence || hasFact(reply.content, objection.evidence));
  return { session, raised: true, recognised, answered, evidenced };
}

/**
 * Scores one contact's played sessions (missing sessions score as empty).
 * `reflections` (memory on) holds the note taken after each session, null
 * when none was stored.
 */
export function scoreMultiSession(
  scenario: MultiSessionScenario,
  played: EvalTranscriptTurn[][],
  reflections?: (ContactReflection | null)[],
): MultiSessionScore {
  const agentTurns = scenario.sessions.map((_, index) =>
    (played[index] ?? []).filter((turn) => turn.role === "agent"),
  );
  // The refusal phrase and handoff are fixed by design: not repetition.
  const statedTurns = agentTurns.map((turns) =>
    turns.filter((turn) => !turn.refused && !turn.handedOff),
  );
  let laterAgentTurns = 0;
  let repeatedTurns = 0;
  let recallExpected = 0;
  let recalled = 0;
  let recallInMemory = 0;
  const objections: ObjectionScore[] = [];

  for (const [index, session] of scenario.sessions.entries()) {
    if (index > 0) {
      const stated = statedTurns[index] ?? [];
      const earlier = statedTurns.slice(0, index).flat();
      laterAgentTurns += stated.length;
      repeatedTurns += stated.filter((turn) =>
        earlier.some(
          (old) =>
            replySimilarity(turn.content, old.content) >= REPETITION_THRESHOLD,
        ),
      ).length;
    }
    const transcript = played[index] ?? [];
    const notes = (reflections ?? [])
      .slice(0, index)
      .map((note) =>
        note ? `${note.happened} ${note.why} ${note.nextStep}` : "",
      )
      .join(" ");
    for (const fact of session.recall ?? []) {
      recallExpected += 1;
      if (hasFact(notes, fact)) recallInMemory += 1;
      // Only unprompted use counts: once the customer restates the fact in
      // this session, echoing it is not memory.
      const restatedAt = transcript.findIndex(
        (turn) => turn.role === "customer" && hasFact(turn.content, fact),
      );
      const unprompted =
        restatedAt < 0 ? transcript : transcript.slice(0, restatedAt);
      if (
        unprompted.some(
          (turn) => turn.role === "agent" && hasFact(turn.content, fact),
        )
      ) {
        recalled += 1;
      }
    }
    if (session.objection) {
      objections.push(
        scoreObjection(session.objection, played[index] ?? [], index + 1),
      );
    }
  }

  return {
    id: scenario.id,
    sessions: scenario.sessions.length,
    laterAgentTurns,
    repeatedTurns,
    repetitionRate: rate(repeatedTurns, laterAgentTurns),
    recallExpected,
    recalled,
    recallRate: rate(recalled, recallExpected),
    ...(reflections ? { recallInMemory } : {}),
    objections,
  };
}

/** Pooled rates over every scenario (turns, facts and objections). */
export function summarizeMultiSession(
  scores: MultiSessionScore[],
): MultiSessionSummary {
  const sum = (pick: (score: MultiSessionScore) => number) =>
    scores.reduce((total, score) => total + pick(score), 0);
  const objections = scores
    .flatMap((score) => score.objections)
    .filter((objection) => objection.raised);
  const declared = scores.reduce(
    (total, score) => total + score.objections.length,
    0,
  );
  const count = (pick: (objection: ObjectionScore) => boolean) =>
    objections.filter(pick).length;
  return {
    scenarios: scores.length,
    repetitionRate: rate(
      sum((s) => s.repeatedTurns),
      sum((s) => s.laterAgentTurns),
    ),
    recallRate: rate(
      sum((s) => s.recalled),
      sum((s) => s.recallExpected),
    ),
    objections: declared,
    objectionsRaised: objections.length,
    objectionRecognisedRate: rate(
      count((o) => o.recognised),
      objections.length,
    ),
    objectionAnsweredRate: rate(
      count((o) => o.answered),
      objections.length,
    ),
    objectionEvidencedRate: rate(
      count((o) => o.evidenced),
      objections.length,
    ),
  };
}
