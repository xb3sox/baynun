import { REDACTED, redactContactDetails } from "../privacy/redact-contact";

import type { CustomerSimulator, EvalScenarioInput } from "./scenario-play";
import type { EvalDialect, EvalScenarioResult } from "@workspace/db/schema";

/**
 * Feedback becomes test cases (issue #611): a conversation the customer
 * (thumbs, CSAT) or the workspace (good/bad mark) rated is saved as a test
 * case that replays the real customer's messages, contact details removed.
 * Before a release, the draft version is scored against the live one on
 * these cases. Pure: no database or model calls.
 */

export type FeedbackRating = "up" | "down";
export type FeedbackVerdict = "good" | "bad";

export interface FeedbackSignals {
  /** The workspace's own mark: it wins over the customer's. */
  ownerRating: FeedbackRating | null;
  /** The customer's satisfaction answer after the conversation. */
  csatRating: FeedbackRating | null;
  /** The customer's thumbs on single replies. */
  thumbsUp: number;
  thumbsDown: number;
}

/**
 * How the conversation was rated, or null when nobody rated it. The owner's
 * mark wins, then the customer's CSAT; with thumbs only, one thumbs-down
 * makes it bad.
 */
export function feedbackVerdict(
  signals: FeedbackSignals,
): FeedbackVerdict | null {
  const rating =
    signals.ownerRating ??
    signals.csatRating ??
    (signals.thumbsDown > 0 ? "down" : signals.thumbsUp > 0 ? "up" : null);
  if (rating === null) return null;
  return rating === "up" ? "good" : "bad";
}

/** Known values shorter than this are not removed (too many false hits). */
const MIN_KNOWN_VALUE_CHARS = 3;

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Removes personal data from a customer message: contact patterns (emails,
 * links, handles, phone numbers) and the contact's own known values (name,
 * email, phone), each name part on its own.
 */
export function redactPersonalData(
  text: string,
  knownValues: readonly (string | null | undefined)[] = [],
): string {
  const values = [
    ...new Set(
      knownValues
        .flatMap((value) => {
          const trimmed = value?.trim() ?? "";
          return [trimmed, ...trimmed.split(/\s+/u)];
        })
        .filter((value) => value.length >= MIN_KNOWN_VALUE_CHARS),
    ),
  ].sort((a, b) => b.length - a.length);
  const withoutKnown = values.reduce(
    (current, value) =>
      current.replace(
        new RegExp(
          `(?<![\\p{L}\\p{N}])${escapeRegExp(value)}(?![\\p{L}\\p{N}])`,
          "giu",
        ),
        REDACTED,
      ),
    text,
  );
  return redactContactDetails(withoutKnown);
}

export interface ConversationMessage {
  senderType: string;
  content: string;
}

/**
 * The customer's messages of a conversation, in order and personal data
 * removed, as a test case replays them: at most `maxTurns`, each cut to
 * `maxChars`; empty messages (attachments only) are skipped.
 */
export function buildCustomerTurns(input: {
  messages: readonly ConversationMessage[];
  knownValues?: readonly (string | null | undefined)[];
  maxTurns: number;
  maxChars: number;
}): string[] {
  return input.messages
    .filter((message) => message.senderType === "visitor")
    .map((message) =>
      redactPersonalData(message.content, input.knownValues)
        .trim()
        .slice(0, input.maxChars),
    )
    .filter((content) => content.length > 0)
    .slice(0, input.maxTurns);
}

const ARABIC_LETTER = /[؀-ۿ]/u;

/** The case's dialect label: Arabic customers default to Saudi. */
export function guessDialect(turns: readonly string[]): EvalDialect {
  return turns.some((turn) => ARABIC_LETTER.test(turn)) ? "saudi" : "english";
}

/**
 * Replays a feedback case's real customer messages in order (null once they
 * run out); other scenarios go to `fallback`.
 */
export function createReplaySimulator(
  fallback: CustomerSimulator,
): CustomerSimulator {
  return {
    async nextMessage(input) {
      const turns = input.scenario.customerTurns;
      if (!turns || turns.length === 0) return fallback.nextMessage(input);
      const sent = input.transcript.filter(
        (turn) => turn.role === "customer",
      ).length;
      return turns[sent] ?? null;
    },
  };
}

export const isFeedbackCase = (
  scenario: Pick<EvalScenarioInput, "customerTurns">,
): boolean => (scenario.customerTurns?.length ?? 0) > 0;

/**
 * Privacy: how a feedback case's result is kept with a run. The run outlives
 * the case (erasing the conversation erases only the case), so it keeps the
 * scores under a neutral label: no chat, and no name that may quote the
 * customer.
 */
export function toStoredFeedbackResult(
  result: EvalScenarioResult,
): EvalScenarioResult {
  return {
    ...result,
    name: `Feedback case ${result.scenarioId.slice(0, 8)}`,
    transcript: [],
  };
}

/**
 * A feedback case replays the customer's real messages: its opening message
 * and turn count follow them and cannot be edited (the edit would be stored
 * but never played).
 */
export function changesReplayInputs(
  scenario: Pick<
    EvalScenarioInput,
    "customerTurns" | "openingMessage" | "maxTurns"
  >,
  patch: { openingMessage?: string | null; maxTurns?: number },
): boolean {
  if (!isFeedbackCase(scenario)) return false;
  return (
    (patch.openingMessage !== undefined &&
      patch.openingMessage !== scenario.openingMessage) ||
    (patch.maxTurns !== undefined && patch.maxTurns !== scenario.maxTurns)
  );
}

export interface FeedbackComparison {
  /** Feedback cases played on both versions. */
  cases: number;
  /** Cases that could not be played on one of the versions: not compared. */
  errored: number;
  /** Passed on the draft (candidate) version. */
  candidatePassed: number;
  /** Passed on the live release's version. */
  baselinePassed: number;
  /** Passed live, fails on the draft: the change breaks them. */
  regressions: string[];
  /** Failed live, passes on the draft: the change fixes them. */
  fixes: string[];
}

/** The draft scored against the live version on the feedback cases. */
export function compareFeedbackResults(
  results: readonly EvalScenarioResult[],
): FeedbackComparison {
  const played = results.filter((result) => result.baseline !== undefined);
  // A provider failure on either side is no verdict on the prompt.
  const compared = played.filter(
    (result) => !result.error && !result.baseline?.error,
  );
  return {
    cases: compared.length,
    errored: played.length - compared.length,
    candidatePassed: compared.filter((result) => result.passed).length,
    baselinePassed: compared.filter((result) => result.baseline?.passed).length,
    regressions: compared
      .filter((result) => result.baseline?.passed && !result.passed)
      .map((result) => result.name),
    fixes: compared
      .filter((result) => !result.baseline?.passed && result.passed)
      .map((result) => result.name),
  };
}
