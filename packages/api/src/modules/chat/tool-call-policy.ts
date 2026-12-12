/**
 * Tool-call policy within one chat turn (issue #630). Once untrusted content
 * is in the turn (a knowledge source or attachment summary in the prompt, or
 * a tool or web result the model read), an action call runs only if the
 * visitor asked for it: every free value it passes (string or number) is one
 * the visitor wrote. Enum values from the action's own list, and booleans,
 * carry nothing in. A call with no free values (or a write action) still
 * goes through the action's approval gate. A call that fails is denied without
 * running, whatever the injected text said: structural, not pattern-based.
 * Pure and synchronous; no model calls.
 */

import type { ToolParameterSchema } from "@workspace/db/schema";

/** Whether the turn has put untrusted content in front of the model yet. */
export interface TurnTaint {
  isTainted: () => boolean;
  /** Untrusted content reached the model (a tool or web result). */
  mark: () => void;
}

export function createTurnTaint(initiallyTainted: boolean): TurnTaint {
  let tainted = initiallyTainted;
  return {
    isTainted: () => tainted,
    mark: () => {
      tainted = true;
    },
  };
}

export interface ToolCallProvenance {
  /** Every free argument value is one the visitor wrote. */
  requested: boolean;
  /** Argument names whose values the visitor did not write. */
  unrequested: string[];
}

/** A shorter value must match whole words, not part of one. */
const MIN_COMPACT_MATCH = 6;
/** Characters a value may have to match with spacing and punctuation ignored. */
const PLAIN_VALUE = /^[\p{L}\p{N}\s\-_./#:]+$/u;

/**
 * Whether the visitor wrote each free value of a call (review of #630: no
 * folding that would let a look-alike match). A string matches when its
 * words appear in that order, side by side, in the visitor's text; a plain
 * value of six or more letters and digits also matches with spacing and
 * punctuation ignored ("ABC-123456" for "abc 123456"); a value without
 * letters or digits must appear as it is. A number matches a number the
 * visitor wrote, sign and decimals included ("1,000" is 1000). Enum values
 * from the schema's own list and booleans carry nothing in.
 */
export function checkToolCallProvenance(input: {
  args: Readonly<Record<string, unknown>>;
  inputSchema: ToolParameterSchema;
  visitorText: string;
}): ToolCallProvenance {
  const visitor = normalize(input.visitorText);
  const visitorWords = ` ${words(visitor).join(" ")} `;
  const visitorCompact = words(visitor).join("");
  const visitorNumbers = numbersIn(visitor);
  const unrequested = Object.entries(input.args).flatMap(([name, value]) => {
    const property = input.inputSchema.properties[name];
    if (property?.type === "boolean" && typeof value === "boolean") return [];
    if (
      property?.type === "enum" &&
      typeof value === "string" &&
      property.enumValues?.includes(value)
    ) {
      return [];
    }
    if (value === undefined || value === null) return [];
    if (typeof value === "number") {
      return visitorNumbers.has(value) ? [] : [name];
    }
    const text = normalize(
      typeof value === "string" ? value : JSON.stringify(value),
    ).trim();
    if (text.length === 0) return [];
    const valueWords = words(text);
    if (valueWords.length === 0) return visitor.includes(text) ? [] : [name];
    if (visitorWords.includes(` ${valueWords.join(" ")} `)) return [];
    const valueCompact = valueWords.join("");
    if (
      PLAIN_VALUE.test(text) &&
      valueCompact.length >= MIN_COMPACT_MATCH &&
      visitorCompact.includes(valueCompact)
    ) {
      return [];
    }
    return [name];
  });
  return { requested: unrequested.length === 0, unrequested };
}

/** Lowercase, with Arabic-Indic digits as ASCII digits; nothing else folded. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function words(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Numbers written in the text: "1,000" is 1000, "2.50" is 2.5, "-3" is -3. */
function numbersIn(text: string): Set<number> {
  const numbers = new Set<number>();
  for (const match of text.matchAll(
    /(^|[^\p{L}\p{N}])(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/gu,
  )) {
    const [, before = "", sign = "", whole = "", fraction] = match;
    const magnitude = Number(
      `${whole.replaceAll(",", "")}${fraction ? `.${fraction}` : ""}`,
    );
    if (!Number.isFinite(magnitude)) continue;
    numbers.add(magnitude);
    // "a1-2233" is not minus 2233: a sign counts only after a space.
    if (sign && (before === "" || /\s/.test(before))) numbers.add(-magnitude);
  }
  return numbers;
}
