/**
 * Follow-up suggestions (issue #101): up to three short replies a visitor
 * can tap after an AI answer, in the website widget and the hosted chat.
 *
 * No second model call: when the agent's toggle is on, the same generation
 * ends its reply with one machine-only line (see `directives.ts`):
 *
 *   [[SUGGEST]] follow-up | follow-up | follow-up
 *
 * The stream scrubber removes that line like any directive, so the visible
 * answer is never held for it. The cleaned list is stored on the reply
 * (`message.metadata.followUpSuggestions`) and served with the messages read.
 */
import { containsContactDetails, isPromptExampleValue } from "./directives";

import type { ParsedDirectives } from "./directives";

export const FOLLOW_UP_SUGGESTIONS_MAX = 3;
export const FOLLOW_UP_SUGGESTION_MAX_CHARS = 80;

/** Where the reply is stored on the agent message. */
export const FOLLOW_UP_METADATA_KEY = "followUpSuggestions";

/** The clients that show suggestion chips. */
const FOLLOW_UP_CHANNELS: ReadonlySet<string> = new Set(["widget", "hosted"]);

/** Whether this turn asks the model for suggestions at all. */
export function wantsFollowUpSuggestions(
  enabled: boolean,
  channel: string,
): boolean {
  return enabled && FOLLOW_UP_CHANNELS.has(channel);
}

// Control and format characters (bidi overrides, zero-width), then list
// markers and the quotes or emphasis a model may wrap a suggestion in.
const INVISIBLE_RE = /[\p{Cc}\p{Cf}]/gu;
const LIST_MARKER_RE = /^(?:[-*•–]|\d{1,2}[.)])\s+/u;
const WRAPPER_RE = /^["'`*_“”«»]+|["'`*_“”«»]+$/gu;
// Links and anything directive-shaped never become a visitor message.
const UNSAFE_RE = /https?:|www\.|\[\[|〔/iu;

function cleanSuggestion(raw: string): string {
  return raw
    .replace(INVISIBLE_RE, "")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(LIST_MARKER_RE, "")
    .replace(WRAPPER_RE, "")
    .trim();
}

/**
 * Text a tap sends as the visitor's own message (a follow-up chip, or an AI
 * choice, issue #510), cleaned; null when it is blank, too long, or has a
 * link, contact details, a copied placeholder or a directive. Nothing in it
 * may pass for details the visitor never gave.
 */
export function cleanTapText(raw: string, maxChars: number): string | null {
  const text = cleanSuggestion(raw);
  if (
    !text ||
    text.length > maxChars ||
    UNSAFE_RE.test(text) ||
    isPromptExampleValue(text) ||
    containsContactDetails(text)
  ) {
    return null;
  }
  return text;
}

/**
 * The `[[SUGGEST]]` payload as at most three short suggestions: cleaned
 * (`cleanTapText`) and de-duplicated (case-insensitive).
 */
export function parseFollowUpSuggestions(payload: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of payload.split("|")) {
    const text = cleanTapText(raw, FOLLOW_UP_SUGGESTION_MAX_CHARS);
    if (!text) continue;
    const key = text.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length === FOLLOW_UP_SUGGESTIONS_MAX) break;
  }
  return out;
}

/**
 * The suggestions stored with a completed reply: none when the toggle is
 * off, on a channel without chips, for a refusal or an empty reply, or when
 * the reply hands the visitor to a person.
 */
export function followUpSuggestionsFor(input: {
  enabled: boolean;
  channel: string;
  isRefusal: boolean;
  visibleText: string;
  parsed: ParsedDirectives;
}): string[] {
  if (!wantsFollowUpSuggestions(input.enabled, input.channel)) return [];
  if (input.isRefusal || !input.visibleText.trim()) return [];
  if (input.parsed.escalate || !input.parsed.followUps) return [];
  return parseFollowUpSuggestions(input.parsed.followUps);
}

/** A stored list read back for a visitor: strings only, within the limits. */
export function readFollowUpSuggestions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is string =>
        typeof item === "string" &&
        item.trim().length > 0 &&
        item.length <= FOLLOW_UP_SUGGESTION_MAX_CHARS,
    )
    .slice(0, FOLLOW_UP_SUGGESTIONS_MAX);
}
