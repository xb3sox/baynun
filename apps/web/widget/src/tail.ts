/**
 * What stands under the newest message, and when: the vote on an answer, and
 * the line above the message box that says the business is closed.
 */
import type { Handling } from "./handoff";

interface Said {
  id?: string;
  role: string;
  text: string;
}

/** The business's own words while it is closed; empty while it is open. */
export function closedTextOf(status: unknown): string {
  const s = status as { isOpen?: unknown; outOfHoursMessage?: unknown } | null;
  return s?.isOpen === false && typeof s.outOfHoursMessage === "string"
    ? s.outOfHoursMessage.trim()
    : "";
}

/** Not once the latest answer says it, a person answers or the talk ended. */
export function showsClosed(
  text: string,
  messages: readonly Said[],
  handling: Handling,
): boolean {
  if (!text || handling === "human" || handling === "resolved") return false;
  const answers = messages.filter((m) => m.role === "assistant");
  return answers.at(-1)?.text.trim() !== text;
}

/**
 * "Was this helpful?" asks about the newest message, only when it is a stored
 * AI answer: not one that asks something back (it brought choices) or that
 * only says the business is closed.
 */
export function canVote(
  last: Said | undefined,
  state: {
    handling: Handling;
    busy: boolean;
    hasChoices: boolean;
    closedText: string;
  },
): boolean {
  return (
    last?.role === "assistant" &&
    !!last.id &&
    state.handling === "ai" &&
    !state.busy &&
    !state.hasChoices &&
    last.text.trim() !== state.closedText
  );
}
