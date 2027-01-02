/** `{{1}}`, `{{ 2 }}`: where a value goes, as `renderTemplatePreview` reads it. */
const PLACE = /\{\{\s*(\d+)\s*\}\}/g;

/** Words that name a place, enough to find it in the message. */
const NEARBY_WORDS = 3;

const MISSING = "[…]";

export type TemplatePart =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "value";
      /** What goes out: the value, or the place itself while it is empty. */
      readonly text: string;
      readonly number: number;
      readonly isFilled: boolean;
    };

/** The message cut at its values. Joined, the parts are the message as sent. */
export function templateParts(
  body: string,
  values: readonly string[],
): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let end = 0;
  for (const match of body.matchAll(PLACE)) {
    if (match.index > end) {
      parts.push({ kind: "text", text: body.slice(end, match.index) });
    }
    const number = Number(match[1]);
    const value = values[number - 1]?.trim();
    parts.push({
      kind: "value",
      text: value || match[0],
      number,
      isFilled: Boolean(value),
    });
    end = match.index + match[0].length;
  }
  if (end < body.length) parts.push({ kind: "text", text: body.slice(end) });
  return parts;
}

/**
 * Where a value goes, in the message's own words: after "Hello". Null when no
 * words tell it from the others.
 */
export function placeOf(
  body: string,
  number: number,
): { side: "after" | "before"; words: string } | null {
  const place = nearestWords(body, number);
  if (!place) return null;
  const numbers = new Set(
    [...body.matchAll(PLACE)].map((match) => Number(match[1])),
  );
  const isShared = [...numbers].some((other) => {
    if (other === number) return false;
    const next = nearestWords(body, other);
    return next?.side === place.side && next.words === place.words;
  });
  return isShared ? null : place;
}

const PUNCTUATION = /^[\s\p{P}]+|[\s\p{P}]+$/gu;

const wordsOf = (part: TemplatePart | undefined) =>
  part?.kind === "text"
    ? part.text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word))
    : [];

function nearestWords(body: string, number: number) {
  const parts = templateParts(body, []);
  const index = parts.findIndex(
    (part) => part.kind === "value" && part.number === number,
  );
  if (index < 0) return null;
  const before = wordsOf(parts[index - 1]).slice(-NEARBY_WORDS);
  const words = before.length > 0 ? before : wordsOf(parts[index + 1]);
  if (words.length === 0) return null;
  return {
    side: before.length > 0 ? ("after" as const) : ("before" as const),
    words: words.slice(0, NEARBY_WORDS).join(" ").replace(PUNCTUATION, ""),
  };
}

/** Meta's name for a template, "renewal_offer", as people read it. */
export function templateTitle(name: string): string {
  const words = name.replaceAll("_", " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The message in one line, to tell one template from another. */
export const templateLine = (body: string) =>
  body.replace(PLACE, MISSING).replace(/\s+/g, " ").trim();
