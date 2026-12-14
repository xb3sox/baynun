import { parseQaChunkContent } from "./parser";

import type { SelectDataSource } from "@workspace/db/schema";

/**
 * Knowledge health (#623): flags the sources that make the agent answer
 * badly. Computed on read from the stored chunks, so nothing is re-embedded
 * and no column is added. Pure: the router reads, this decides.
 */

export const SOURCE_HEALTH_FLAG = {
  unreadable: {
    fix: "Upload a version with selectable text, or paste the text as an article.",
  },
  duplicate: {
    fix: "Delete one of the two sources, so the agent reads one version.",
  },
  conflicting: {
    fix: "Correct the outdated source so both agree, or delete it.",
  },
} as const;

/** Fewer letters than this and a source holds nothing to answer from. */
const MIN_LETTERS = 40;
/** A Q&A pair is short by design. */
const MIN_QA_LETTERS = 10;
/** Below this share of letters, the text is extraction junk. */
const MIN_LETTER_SHARE = 0.5;
/** Above this share of U+FFFD, the text was decoded wrongly. */
const MAX_REPLACEMENT_SHARE = 0.02;
/** Word 3-grams shared (Jaccard) for two sources to be near-duplicates. */
const DUPLICATE_SIMILARITY = 0.8;
const SHINGLE_WORDS = 3;
/** Only the start of a very long source is read and compared. */
export const HEALTH_MAX_CHUNKS = 100;
const MAX_COMPARED_CHARS = 50_000;
/** Facts kept per source, so repeated labels cannot blow up pairing. */
const MAX_FACTS = 500;
const MAX_QUOTED_CHARS = 80;

const FACT_LINE = /^([^:：\n]{2,60}?)\s*(?:[:：]|\s[-–—]\s)\s*(\S.{0,119})$/u;
const MAX_LABEL_WORDS = 6;
/** A question is a longer label. */
const MAX_QUESTION_WORDS = 12;

export function checkKnowledgeHealth(
  sources: readonly HealthCheckSource[],
): SourceHealth[] {
  const prepared = sources.map(prepareSource);
  const flags = prepared.map((source): SourceHealthFlag[] =>
    source.isReadable
      ? []
      : [
          {
            kind: "unreadable",
            reason:
              "This source has almost no readable text, for example a scanned PDF or an image.",
            fix: SOURCE_HEALTH_FLAG.unreadable.fix,
          },
        ],
  );

  const readable = prepared.flatMap((source, index) =>
    source.isReadable ? [{ ...source, index }] : [],
  );

  for (const [i, a] of readable.entries()) {
    for (const b of readable.slice(i + 1)) {
      if (similarity(a.shingles, b.shingles) < DUPLICATE_SIMILARITY) continue;
      flags[a.index]?.push(duplicateFlag(b));
      flags[b.index]?.push(duplicateFlag(a));
    }
  }

  for (const [a, b] of conflictingFacts(readable)) {
    flags[a.index]?.push(conflictFlag(a, b));
    flags[b.index]?.push(conflictFlag(b, a));
  }

  return sources.map((source, index) => {
    const sourceFlags = flags[index] ?? [];
    return {
      sourceId: source.id,
      status: sourceFlags[0]?.kind ?? "healthy",
      flags: sourceFlags,
    };
  });
}

function prepareSource(source: HealthCheckSource): PreparedSource {
  // Q&A chunks are recognised by their stored shape, not the source type:
  // an uploaded Q&A JSON file is a "file" source holding the same chunks.
  const parts = source.chunks.map((chunk) => ({
    chunk,
    pair: parseQaChunkContent(chunk),
  }));
  const isAllQa = parts.length > 0 && parts.every((part) => part.pair !== null);
  const text = joinUpTo(
    parts.map(({ chunk, pair }) =>
      pair ? `${pair.question}\n${pair.answer}` : chunk,
    ),
    MAX_COMPARED_CHARS,
  );

  const facts: Fact[] = [];
  for (const { chunk, pair } of parts) {
    if (facts.length >= MAX_FACTS) break;
    if (pair) {
      facts.push(...toFact(pair.question, pair.answer, MAX_QUESTION_WORDS));
      continue;
    }
    for (const line of chunk.split("\n")) {
      const match = FACT_LINE.exec(line.trim());
      if (match) {
        facts.push(...toFact(match[1] ?? "", match[2] ?? "", MAX_LABEL_WORDS));
      }
    }
  }

  return {
    id: source.id,
    name: source.name,
    isReadable: isReadable(
      text,
      source.type === "qa" || isAllQa ? MIN_QA_LETTERS : MIN_LETTERS,
    ),
    shingles: shinglesOf(text),
    facts: facts.slice(0, MAX_FACTS),
  };
}

/** Joins parts with newlines, stopping once `max` characters are reached. */
function joinUpTo(parts: readonly string[], max: number): string {
  let text = "";
  for (const part of parts) {
    text = text ? `${text}\n${part}` : part;
    if (text.length >= max) return text.slice(0, max);
  }
  return text;
}

function isReadable(text: string, minLetters: number): boolean {
  const visible = text.replace(/\s+/g, "");
  const letters = visible.match(/\p{L}/gu)?.length ?? 0;
  if (letters < minLetters) return false;
  const replacements = visible.match(/�/g)?.length ?? 0;
  if (replacements / visible.length > MAX_REPLACEMENT_SHARE) return false;
  return letters / visible.length >= MIN_LETTER_SHARE;
}

function shinglesOf(text: string): Set<string> {
  const words = normalize(text).split(" ").filter(Boolean);
  const shingles = new Set<string>();
  for (let i = 0; i + SHINGLE_WORDS <= words.length; i++) {
    shingles.add(words.slice(i, i + SHINGLE_WORDS).join(" "));
  }
  return shingles;
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  // Jaccard is at most |small| / |large|: skip pairs that cannot reach it.
  if (small.size / large.size < DUPLICATE_SIMILARITY) return 0;
  let shared = 0;
  for (const shingle of small) if (large.has(shingle)) shared++;
  return shared / (a.size + b.size - shared);
}

/** A labelled value with numbers in it (a price, hours, a phone, a count). */
function toFact(label: string, value: string, maxWords: number): Fact[] {
  const key = normalize(label);
  const words = key.split(" ").filter(Boolean);
  if (!words.length || words.length > maxWords) return [];
  if (!/\p{L}/u.test(key) || value.startsWith("//")) return [];
  const numbers = toAsciiDigits(value).match(/\d+(?:[.,]\d+)*/g);
  if (!numbers) return [];
  return [
    {
      key,
      label: label.trim(),
      value: value.trim(),
      numbers: numbers.map(toNumber).sort().join("|"),
    },
  ];
}

/**
 * One spelling per value: "1,000" is a thousand, "2,5" is two and a half,
 * and "25.00" is 25.
 */
function toNumber(text: string): string {
  const plain = /^\d{1,3}(?:,\d{3})+$/.test(text)
    ? text.replace(/,/g, "")
    : text.replace(",", ".");
  // Identifiers stay exact: a leading zero ("0012", "05…") or a long digit
  // run (phone, account numbers) is meaningful, unlike in "0.5".
  if (/^0\d/.test(plain) || plain.replace(".", "").length > 15) return plain;
  const value = Number(plain);
  return Number.isFinite(value) ? String(value) : plain;
}

/** Pairs of sources that state the same labelled fact with other numbers. */
function conflictingFacts(
  sources: readonly IndexedSource[],
): [ConflictSide, ConflictSide][] {
  // One fact per (key, source): a repeated label cannot grow the pairing.
  const byKey = new Map<string, Map<number, ConflictSide>>();
  for (const source of sources) {
    for (const fact of source.facts) {
      const sides = byKey.get(fact.key) ?? new Map<number, ConflictSide>();
      if (!sides.has(source.index))
        sides.set(source.index, { ...source, fact });
      byKey.set(fact.key, sides);
    }
  }
  const seen = new Set<string>();
  const pairs: [ConflictSide, ConflictSide][] = [];
  for (const sides of byKey.values()) {
    const list = [...sides.values()];
    for (const [i, a] of list.entries()) {
      for (const b of list.slice(i + 1)) {
        const pairKey = `${a.index}|${b.index}`;
        if (a.fact.numbers === b.fact.numbers || seen.has(pairKey)) continue;
        seen.add(pairKey);
        pairs.push([a, b]);
      }
    }
  }
  return pairs;
}

function duplicateFlag(other: IndexedSource): SourceHealthFlag {
  return {
    kind: "duplicate",
    reason: `Almost the same text as "${other.name}".`,
    fix: SOURCE_HEALTH_FLAG.duplicate.fix,
    relatedSource: { id: other.id, name: other.name },
  };
}

function conflictFlag(
  self: ConflictSide,
  other: ConflictSide,
): SourceHealthFlag {
  return {
    kind: "conflicting",
    reason: `Says "${quote(self.fact.label)}: ${quote(self.fact.value)}", but "${other.name}" says "${quote(other.fact.value)}".`,
    fix: SOURCE_HEALTH_FLAG.conflicting.fix,
    relatedSource: { id: other.id, name: other.name },
  };
}

function quote(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > MAX_QUOTED_CHARS
    ? `${compact.slice(0, MAX_QUOTED_CHARS)}…`
    : compact;
}

/** Lowercase words only, with Arabic letter variants and diacritics folded. */
function normalize(text: string): string {
  return toAsciiDigits(text)
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function toAsciiDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export type SourceHealthFlagKind = keyof typeof SOURCE_HEALTH_FLAG;

export interface HealthCheckSource {
  id: string;
  name: string;
  type: SelectDataSource["type"];
  /** The source's chunks, in order. */
  chunks: readonly string[];
}

export interface SourceHealthFlag {
  kind: SourceHealthFlagKind;
  reason: string;
  fix: string;
  relatedSource?: { id: string; name: string };
}

export interface SourceHealth {
  sourceId: string;
  status: SourceHealthFlagKind | "healthy";
  flags: SourceHealthFlag[];
}

interface Fact {
  key: string;
  label: string;
  value: string;
  numbers: string;
}

interface PreparedSource {
  id: string;
  name: string;
  isReadable: boolean;
  shingles: Set<string>;
  facts: Fact[];
}

interface IndexedSource extends PreparedSource {
  index: number;
}

interface ConflictSide extends IndexedSource {
  fact: Fact;
}
