/**
 * Bounds the work of the regex guards (handoff, booking, contact details,
 * prompt injection) on long messages (issue #656). Some patterns backtrack
 * quadratically on long whitespace runs or repeated tokens, so each guard
 * reads overlapping windows of a bounded size instead of the whole text:
 * the cost stays about linear in the message length and no part of the
 * message is skipped (padding around an injection does not hide it).
 */

/** Longest text one guard pass reads. */
export const GUARD_WINDOW_CHARS = 2_000;
/** Shared by two neighbouring windows: longer than any pattern's match. */
export const GUARD_WINDOW_OVERLAP = 500;
/**
 * Past this many windows the text is not read further. A window advances by
 * about `GUARD_WINDOW_CHARS - GUARD_WINDOW_OVERLAP` (1500) chars, so this
 * reads at least 90k chars (checked by a test): far above the chat's
 * per-message limit.
 */
export const GUARD_MAX_WINDOWS = 64;

/**
 * Marks a cut inside the message, at the start or end of a window: it is
 * not a letter, a space or punctuation, so `^`, `$` and "the clause ends
 * here" lookaheads do not match at a cut.
 */
const CUT = "\0";

export interface GuardWindows {
  windows: string[];
  /** The text goes on past the last window: a refusal guard fails closed. */
  truncated: boolean;
}

/**
 * Runs of spaces and tabs become one space, runs of line breaks one line
 * break and runs of 4+ sentence marks ("!!!!", "?!?!.") their first 3 (the
 * patterns read `\s+` and `[.!؟?]*` the same way), so no match outgrows
 * the window overlap. NUL is dropped.
 */
export function collapseGuardWhitespace(text: string): string {
  return text
    .replace(/\0/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\n ]*/g, "\n")
    .replace(/[.!؟?]{4,}/g, (run) => run.slice(0, 3));
}

const isSpace = (char: string | undefined) => char === " " || char === "\n";

/** Index of the first space, else the last index (drops the whole word). */
function firstSpace(text: string): number {
  const space = text.search(/[ \n]/);
  return space < 0 ? text.length - 1 : space;
}

/** Index of the last space, else -1. */
function lastSpace(text: string): number {
  return Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"));
}

/** Last space in `(from, to]`, else `to` (a single very long word). */
function cutBefore(text: string, from: number, to: number): number {
  for (let index = to; index > from; index -= 1) {
    if (isSpace(text[index])) return index;
  }
  return to;
}

/** First word start in `[from, to)`, else `from`. */
function startAfter(text: string, from: number, to: number): number {
  for (let index = from; index < to; index += 1) {
    if (isSpace(text[index])) return index + 1;
  }
  return from;
}

/**
 * The collapsed text in windows of at most `GUARD_WINDOW_CHARS`, each
 * overlapping the previous one by about `GUARD_WINDOW_OVERLAP` and cut at a
 * space where possible, so no word is split and every match shorter than
 * the overlap lies whole in some window. A word too long to cut around
 * (500+ chars, no space) is dropped at the cut rather than split: a split
 * would invent a word start ("…aabook-") or realign a digit run into a
 * phone number.
 */
export function guardWindows(text: string): GuardWindows {
  const collapsed = collapseGuardWhitespace(text);
  if (collapsed.length <= GUARD_WINDOW_CHARS) {
    return { windows: [collapsed], truncated: false };
  }
  const windows: string[] = [];
  let start = 0;
  while (windows.length < GUARD_MAX_WINDOWS) {
    const limit = start + GUARD_WINDOW_CHARS;
    const end =
      limit >= collapsed.length
        ? collapsed.length
        : cutBefore(collapsed, limit - GUARD_WINDOW_OVERLAP, limit);
    const last = end >= collapsed.length;
    let body = collapsed.slice(start, end);
    if (start > 0 && !isSpace(collapsed[start - 1])) {
      body = body.slice(firstSpace(body) + 1);
    }
    if (!last && !isSpace(collapsed[end])) {
      body = body.slice(0, Math.max(lastSpace(body), 0));
    }
    windows.push(`${start > 0 ? CUT : ""}${body}${last ? "" : CUT}`);
    if (last) return { windows, truncated: false };
    start = startAfter(collapsed, end - GUARD_WINDOW_OVERLAP, end);
  }
  return { windows, truncated: true };
}

/** Some window of `text` passes `test`. */
export function someGuardWindow(
  text: string,
  test: (window: string) => boolean,
): boolean {
  return guardWindows(text).windows.some(test);
}
