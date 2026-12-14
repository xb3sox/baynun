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
      });
      return { ...claim, supported };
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

/** Offline verifier: lexical overlap of the claim with its sources (Arabic aware). */
export function createLexicalClaimVerifier(
  threshold = CLAIM_LEXICAL_THRESHOLD,
): ClaimVerifier {
  return {
    async verify({ claim, sources }) {
      return {
        supported: lexicalSupport(claim, sources.join(" ")) >= threshold,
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
