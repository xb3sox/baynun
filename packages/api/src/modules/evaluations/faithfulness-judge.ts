import { normalizeArabicText } from "./arabic-text";
import { lexicalSupport } from "./golden-arabic";
import { analyzeCitations } from "./ragas-evaluator";

/**
 * Offline claim-level faithfulness judge (issue #604). Splits an answer into
 * claims and checks each against the sources it cites. The verifier is
 * pluggable: a lexical one runs offline; a live LLM judge plugs in for #136.
 */

/** Inline verification is proposed only if faithfulness stays below this. */
export const FAITHFULNESS_INLINE_LIMIT = 0.95;
/** Required agreement between the judge and hand-labelled answers. */
export const JUDGE_AGREEMENT_TARGET = 0.85;
/** Share of a claim's content tokens that must appear in its sources. */
export const CLAIM_LEXICAL_THRESHOLD = 0.6;

export interface Claim {
  text: string;
  citations: number[];
}

export interface ClaimVerdict extends Claim {
  supported: boolean;
}

export interface ClaimVerifier {
  verify(input: {
    claim: string;
    sources: string[];
    /** The whole answer: shows what the claim is about, never evidence. */
    answer?: string;
  }): Promise<{ supported: boolean }>;
}

export interface FaithfulnessInput {
  answer: string;
  contexts: string[];
  refusalPhrase?: string;
}

export interface FaithfulnessResult {
  isRefusal: boolean;
  claims: ClaimVerdict[];
  unsupportedClaims: number;
  unsupportedRate: number;
}

export interface FaithfulnessSummary {
  answers: number;
  claims: number;
  unsupportedClaims: number;
  unsupportedClaimRate: number;
  faithfulness: number;
  inlineVerificationProposed: boolean;
}

export interface LabelledVerdict {
  id: string;
  supported: boolean;
}

export interface JudgeAgreementReport {
  compared: number;
  agreed: number;
  agreement: number;
  meetsTarget: boolean;
}

const CITATION = /\[(\d+)\]/g;
const LIST_MARKER = /^\s*(?:[-*•]|\d+[.)])\s+/gm;
const BOILERPLATE = /^Based on the available sources:\s*/i;
// Citations written after the stop (`.[1]`) move before it so they stay with their claim.
const TRAILING_CITATIONS = /([.!?؟;؛،])((?:\[\d+\])+)/g;
// Sentence and clause ends (. ! ? ؟ ; ؛ ،) followed by space or end (keeps 12.5
// whole, skips common abbreviations), or a newline. The Arabic comma is a
// boundary on purpose: Arabic joins separate claims with it.
const CLAIM_BOUNDARY =
  /(?<=[.!?؟;؛،])(?<!\b(?:Dr|Mr|Mrs|Ms|St|vs|e\.g|i\.e)\.)(?=\s|$)|\n+/;

/**
 * An answer to a yes/no question says nothing a source could state: it is
 * not a claim of its own (#1175). Written as `wordsOf` returns them.
 */
const BARE_ANSWERS = new Set([
  "yes",
  "no",
  "نعم",
  "لا",
  "ايه",
  "اي",
  "ايوه",
  "ايوا",
  "اجل",
  "كلا",
]);

/** Fewer words than this can be found in a source by chance. */
const MIN_VERBATIM_WORDS = 3;
/** Next to a quoted part, these can turn its meaning around. */
const QUALIFIERS = new Set(
  "not no never without unless except only if when after before over under above below لا ليس ليست لم لن ما غير بدون الا اذا لو فقط عند بعد قبل فوق تحت التي الذي اللي".split(
    " ",
  ),
);

/** Splits an answer into claims, each with the citation numbers it carries. */
export function splitClaims(answer: string): Claim[] {
  const body = answer
    .replace(BOILERPLATE, "")
    .replace(LIST_MARKER, "")
    .replace(TRAILING_CITATIONS, "$2$1");
  const claims: Claim[] = [];
  for (const fragment of body.split(CLAIM_BOUNDARY)) {
    const citations = [...fragment.matchAll(CITATION)].map((m) => Number(m[1]));
    const text = fragment
      .replace(CITATION, " ")
      .replace(/[.!?؟;؛,،\s]+$/u, "")
      .replace(/\s+/g, " ")
      .trim();
    if (isBareAnswer(text)) continue;
    const previous = claims.at(-1);
    if (text) claims.push({ text, citations: unique(citations) });
    else if (previous && citations.length > 0) {
      previous.citations = unique([...previous.citations, ...citations]);
    }
  }
  return claims;
}

/** Judges every claim against its cited sources (or the answer's, if uncited). */
export async function judgeAnswerFaithfulness(
  input: FaithfulnessInput,
  verifier: ClaimVerifier,
): Promise<FaithfulnessResult> {
  const isRefusal =
    input.refusalPhrase !== undefined &&
    input.answer.trim() === input.refusalPhrase.trim();
  if (isRefusal) {
    return { isRefusal, claims: [], unsupportedClaims: 0, unsupportedRate: 0 };
  }

  const answerCitations = analyzeCitations(
    input.answer,
    input.contexts.length,
  ).validIndices;
  const claims = await Promise.all(
    splitClaims(input.answer).map(async (claim) => {
      const own = claim.citations.filter(
        (i) => i >= 1 && i <= input.contexts.length,
      );
      const indices = claim.citations.length > 0 ? own : answerCitations;
      const sources = indices.map((i) => input.contexts[i - 1] ?? "");
      if (sources.length === 0) return { ...claim, supported: false };
      const { supported } = await verifier.verify({
        claim: claim.text,
        sources,
        answer: input.answer,
      });
      return {
        ...claim,
        supported: supported || isWordForWord(claim.text, sources),
      };
    }),
  );
  const unsupportedClaims = claims.filter((c) => !c.supported).length;
  return {
    isRefusal,
    claims,
    unsupportedClaims,
    unsupportedRate: ratio(unsupportedClaims, claims.length),
  };
}

function isBareAnswer(text: string): boolean {
  const words = wordsOf(text);
  return words.length === 1 && BARE_ANSWERS.has(words[0]!);
}

/** Words and numbers as compared: one spelling, Western digits. */
function wordsOf(text: string): string[] {
  return (
    normalizeArabicText(text.replace(/اً|ًا/g, "")).match(
      /\p{N}+(?:[.,:]\p{N}+)*|[\p{L}\p{N}]+/gu,
    ) ?? []
  );
}

/**
 * Whether one clause of a source holds the claim word for word (a leading
 * Arabic "and" aside). A judge that calls such a claim unsupported is wrong
 * (#1175). A part of a clause counts only while the rest cannot change its
 * meaning ("delivery is free" of "delivery is free over 299 SAR").
 */
function isWordForWord(claim: string, sources: string[]): boolean {
  const words = wordsOf(claim);
  if (words.length < MIN_VERBATIM_WORDS) return false;
  const [first = "", ...rest] = words;
  const spellings = first.startsWith("و")
    ? [words, [first.slice(1), ...rest]]
    : [words];
  return sources
    .flatMap((source) => source.split(CLAIM_BOUNDARY))
    .map(wordsOf)
    .some((clause) =>
      spellings.some((spelling) =>
        clause.some((_, at) => {
          const end = at + spelling.length;
          return (
            spelling.every((word, i) => clause[at + i] === word) &&
            ![...clause.slice(0, at), ...clause.slice(end)].some((word) =>
              QUALIFIERS.has(word),
            )
          );
        }),
      ),
    );
}

/** Whether the sources hold every number of the claim. */
function hasItsNumbers(claim: string, sources: string[]): boolean {
  const known = new Set(sources.flatMap(wordsOf));
  return wordsOf(claim)
    .filter((word) => /\p{N}/u.test(word))
    .every((number) => known.has(number));
}

/**
 * Offline verifier: lexical overlap of the claim with its sources (Arabic
 * aware). A number no source has is invented, however much else overlaps.
 */
export function createLexicalClaimVerifier(
  threshold = CLAIM_LEXICAL_THRESHOLD,
): ClaimVerifier {
  return {
    async verify({ claim, sources }) {
      return {
        supported:
          hasItsNumbers(claim, sources) &&
          lexicalSupport(claim, sources.join(" ")) >= threshold,
      };
    },
  };
}

/** Pools claims across answers into one unsupported-claim rate. */
export function summarizeFaithfulness(
  results: FaithfulnessResult[],
): FaithfulnessSummary {
  const claims = results.reduce((n, r) => n + r.claims.length, 0);
  const unsupportedClaims = results.reduce(
    (n, r) => n + r.unsupportedClaims,
    0,
  );
  const unsupportedClaimRate = ratio(unsupportedClaims, claims);
  const faithfulness = round4(1 - unsupportedClaimRate);
  // Compare the unrounded value so rounding cannot hide a miss.
  const exactFaithfulness = claims === 0 ? 1 : 1 - unsupportedClaims / claims;
  return {
    answers: results.length,
    claims,
    unsupportedClaims,
    unsupportedClaimRate,
    faithfulness,
    inlineVerificationProposed:
      claims > 0 && exactFaithfulness < FAITHFULNESS_INLINE_LIMIT,
  };
}

/** Agreement between judge verdicts and hand labels, matched by id. */
export function judgeAgreement(
  judged: LabelledVerdict[],
  labels: LabelledVerdict[],
): JudgeAgreementReport {
  const byId = uniqueById(labels);
  const pairs = [...uniqueById(judged)]
    .filter(([id]) => byId.has(id))
    .map(([id, supported]) => ({ id, supported }));
  const agreed = pairs.filter((j) => byId.get(j.id) === j.supported).length;
  const agreement = ratio(agreed, pairs.length);
  return {
    compared: pairs.length,
    agreed,
    agreement,
    meetsTarget: pairs.length > 0 && agreement >= JUDGE_AGREEMENT_TARGET,
  };
}

/** Maps id to verdict; throws on a repeated id so agreement is never skewed. */
function uniqueById(verdicts: LabelledVerdict[]): Map<string, boolean> {
  const byId = new Map<string, boolean>();
  for (const v of verdicts) {
    if (byId.has(v.id)) throw new Error(`Duplicate verdict id: ${v.id}`);
    byId.set(v.id, v.supported);
  }
  return byId;
}

function unique(values: number[]): number[] {
  return [...new Set(values)];
}

function ratio(part: number, whole: number): number {
  return whole === 0 ? 0 : round4(part / whole);
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}
