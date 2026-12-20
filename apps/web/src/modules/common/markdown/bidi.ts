/**
 * Bidi isolation for chat text. URLs, emails, phone numbers and order IDs
 * are neutral-heavy runs: inside Arabic text the Unicode bidi algorithm
 * reorders their parts (`+966 50 123` shows as `123 50 +966`). Wrapping each
 * one in <bdi> keeps its characters in typed order in both directions.
 */

const DIGIT = "[0-9٠-٩۰-۹]";

const ISOLATE_PATTERN = new RegExp(
  [
    // URL; trailing punctuation (Latin and Arabic) stays outside.
    String.raw`(?:https?:\/\/|www\.)[^\s<>"']*[^\s<>"'.,;:!?)\]،؛؟]`,
    // Email. Starts at a token boundary and is bounded, so a long run of
    // word characters is scanned once instead of from every position.
    String.raw`(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}`,
    // Phone: optional +, then digit groups split by one space, dot, dash or ().
    String.raw`\+?\(?${DIGIT}+\)?(?:[\s.-]?\(?${DIGIT}+\)?)+`,
    // Order or reference ID: `#1042`, `ORD-1042`, `Baynun-42`.
    String.raw`#[0-9A-Za-z][\w-]*|(?<![\w-])[A-Za-z]+[-_]?[0-9][\w-]*`,
  ].join("|"),
  "g",
);

const MIN_PHONE_DIGITS = 7;
const DIGIT_TEST = new RegExp(DIGIT, "g");
const LATIN_OR_SYMBOL = /[A-Za-z#@/]/;

export interface BidiSegment {
  text: string;
  isolate: boolean;
}

/** Splits text into plain runs and runs that must be wrapped in <bdi>. */
export function splitBidiIsolates(text: string): BidiSegment[] {
  const segments: BidiSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(ISOLATE_PATTERN)) {
    const value = match[0];
    const start = match.index;
    if (!shouldIsolate(value)) continue;
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), isolate: false });
    }
    segments.push({ text: value, isolate: true });
    cursor = start + value.length;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), isolate: false });
  }
  return segments;
}

/** A bare number group only counts as a phone number when it is long enough. */
function shouldIsolate(value: string): boolean {
  if (LATIN_OR_SYMBOL.test(value)) return true;
  return (value.match(DIGIT_TEST)?.length ?? 0) >= MIN_PHONE_DIGITS;
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const SKIP_TAGS = new Set(["a", "bdi", "code", "pre", "kbd", "samp"]);

const isolateNode = (node: HastNode) => {
  if (!node.children) return;
  if (node.tagName && SKIP_TAGS.has(node.tagName)) return;
  node.children = node.children.flatMap((child): HastNode[] => {
    if (child.type !== "text" || !child.value) {
      isolateNode(child);
      return [child];
    }
    const segments = splitBidiIsolates(child.value);
    if (!segments.some((segment) => segment.isolate)) return [child];
    return segments.map(({ text, isolate }) =>
      isolate
        ? {
            type: "element",
            tagName: "bdi",
            properties: {},
            children: [{ type: "text", value: text }],
          }
        : { type: "text", value: text },
    );
  });
};

/**
 * Rehype plugin: wraps URLs, emails, phone numbers and order IDs in <bdi>.
 * Runs after sanitizing; code and links (already isolated) are left alone.
 */
export function rehypeBidiIsolate() {
  return (tree: HastNode) => {
    isolateNode(tree);
  };
}
