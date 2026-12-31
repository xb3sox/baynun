import { logger } from "@workspace/shared/logger";

import { parseChatModelId } from "../ai/model-id";
import { isEvalBudgetError } from "./eval-budget";
import {
  createLexicalClaimVerifier,
  judgeAnswerFaithfulness,
  summarizeFaithfulness,
} from "./faithfulness-judge";

import type { IModelGateway } from "../core/contracts/model-gateway";
import type { EvalBudget } from "./eval-budget";
import type {
  ClaimVerifier,
  FaithfulnessInput,
  FaithfulnessResult,
  FaithfulnessSummary,
} from "./faithfulness-judge";

/**
 * Output allowance of the claim judge (issue #872): room for a short
 * preamble or markdown around the verdict, which some providers add.
 */
const JUDGE_MAX_OUTPUT_TOKENS = 64;
/** Asks again once when a reply carries no verdict. */
const JUDGE_ATTEMPTS = 2;
/** Largest --max-cases / --max-tokens a CLI accepts. */
const CAP_LIMITS = { "--max-cases": 1000, "--max-tokens": 10_000_000 } as const;
const JUDGE_TIMEOUT_MS = 30_000;

export interface EvalCaps {
  maxCases?: number;
  maxTokens?: number;
  claimJudge: boolean;
}

export interface ClaimJudgeReport {
  judgeMode: "llm" | "lexical";
  /** Answers judged before the budget stopped the judge. */
  judged: FaithfulnessResult[];
  skipped: number;
  summary: FaithfulnessSummary;
}

/**
 * Live claim judge: asks the model whether the sources fully support the
 * claim. Needs a gateway with `generateText` (live only).
 */
export function createLlmClaimVerifier(input: {
  gateway: IModelGateway;
  workspaceId: string;
  model: string;
}): ClaimVerifier {
  const { gateway } = input;
  if (!gateway.generateText) {
    throw new Error("The LLM claim judge needs a live gateway");
  }
  return {
    async verify({ claim, sources, answer }) {
      let text: string | null | undefined;
      for (let attempt = 0; attempt < JUDGE_ATTEMPTS; attempt++) {
        const result = await gateway.generateText?.({
          workspaceId: input.workspaceId,
          model: input.model,
          system:
            "You check one claim against source excerpts. The claim is cut from a longer answer: use the full answer only to see what the claim is about, never as evidence. Reply SUPPORTED only if the excerpts state everything the claim says, in the same or other words; otherwise reply UNSUPPORTED. Reply with that one word.",
          prompt: [
            `Sources:\n${sources.map((s, i) => `[${i + 1}] ${s}`).join("\n")}`,
            ...(answer
              ? [`Full answer (context, not evidence): ${answer}`]
              : []),
            `Claim: ${claim}`,
          ].join("\n\n"),
          maxOutputTokens: JUDGE_MAX_OUTPUT_TOKENS,
          timeoutMs: JUDGE_TIMEOUT_MS,
          // Thinking models (Gemini, Claude) otherwise spend the allowance
          // on reasoning and return no text (issue #872).
          ...(judgeTurnsThinkingOff(input.model) && {
            reasoning: "none" as const,
          }),
        });
        text = result?.text;
        const verdict = parseJudgeVerdict(text ?? null);
        if (verdict !== null) return { supported: verdict };
      }
      throw new Error(
        `The claim judge gave no verdict: ${JSON.stringify(text)}`,
      );
    },
  };
}

/**
 * SUPPORTED → true; UNSUPPORTED, or SUPPORTED with any negation or hedge
 * anywhere in the reply ("not fully supported", "not possible to conclude
 * … supported") → false; no verdict word → null. Markdown and line breaks
 * are ignored (issue #872). A hedged reply never counts as a pass.
 */
export function parseJudgeVerdict(text: string | null): boolean | null {
  const plain = text?.toUpperCase().replace(/[*_`]/g, " ").replace(/\s+/g, " ");
  if (!plain || !/SUPPORTED\b/.test(plain)) return null;
  if (/\bUNSUPPORTED\b/.test(plain) || JUDGE_HEDGE.test(plain)) return false;
  return /\bSUPPORTED\b/.test(plain) ? true : null;
}

/** Words that make a SUPPORTED reply a negation or a doubt. */
const JUDGE_HEDGE =
  /\b(NOT|NO|NEVER|NEITHER|NOR|CANNOT|CAN'T|ISN'T|AREN'T|DOESN'T|PARTIALLY|PARTLY|UNCLEAR|UNCERTAIN|INSUFFICIENT|INSUFFICIENTLY|MAYBE|POSSIBLY|PERHAPS|MIGHT)\b/;

/**
 * Thinking off where the provider accepts it: Claude (thinking disabled)
 * and Gemini except 2.5 Pro (no zero budget). OpenAI keeps its default:
 * its older reasoning models refuse `none`, and the rest do not think.
 */
export function judgeTurnsThinkingOff(model: string): boolean {
  const { provider, name } = parseChatModelId(model);
  if (provider === "anthropic") return true;
  return provider === "google" && !name.startsWith("gemini-2.5-pro");
}

/**
 * Judges answers in order until the budget stops it. An answer the judge
 * could not finish (cap reached, no verdict, provider error) is skipped,
 * never scored.
 */
export async function judgeAnswers(
  answers: FaithfulnessInput[],
  verifier: ClaimVerifier,
  judgeMode: ClaimJudgeReport["judgeMode"],
  budget: EvalBudget,
): Promise<ClaimJudgeReport> {
  const judged: FaithfulnessResult[] = [];
  for (const answer of answers) {
    if (budget.isExhausted()) break;
    try {
      judged.push(await judgeAnswerFaithfulness(answer, verifier));
    } catch (error) {
      if (isEvalBudgetError(error)) break;
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "The claim judge skipped an answer",
      );
    }
  }
  return {
    judgeMode,
    judged,
    skipped: answers.length - judged.length,
    summary: summarizeFaithfulness(judged),
  };
}

/**
 * Judges the collected answers: the LLM judge on a live gateway (only live
 * gateways have `generateText`), the offline lexical judge otherwise.
 */
export async function runClaimJudge(input: {
  answers: FaithfulnessInput[];
  gateway: IModelGateway;
  model: string;
  budget: EvalBudget;
}): Promise<ClaimJudgeReport> {
  const isLlm = input.gateway.generateText !== undefined;
  const verifier = isLlm
    ? createLlmClaimVerifier({
        gateway: input.gateway,
        workspaceId: "eval_claim_judge",
        model: input.model,
      })
    : createLexicalClaimVerifier();
  return judgeAnswers(
    input.answers,
    verifier,
    isLlm ? "llm" : "lexical",
    input.budget,
  );
}

export function formatClaimJudgeReport(
  title: string,
  report: ClaimJudgeReport,
): string {
  const { summary } = report;
  if (summary.answers === 0) {
    return `### ${title}\n\n**No answer was judged** (${report.skipped} skipped): no claim faithfulness measured.\n`;
  }
  return [
    `### ${title}`,
    "",
    `- **Judge:** \`${report.judgeMode}\``,
    `- **Answers judged:** ${summary.answers} (skipped: ${report.skipped})`,
    `- **Claims:** ${summary.claims}, unsupported: ${summary.unsupportedClaims}`,
    `- **Unsupported-claim rate:** ${summary.unsupportedClaimRate.toFixed(4)}`,
    `- **Claim faithfulness:** ${summary.faithfulness.toFixed(4)}`,
    `- **Inline verification proposed (< 0.95):** ${summary.inlineVerificationProposed ? "yes" : "no"}`,
    ...report.judged.flatMap((answer) =>
      answer.claims
        .filter((claim) => !claim.supported)
        .map((claim) => `  - Unsupported: ${claim.text}`),
    ),
    "",
  ].join("\n");
}

export function formatBudgetLine(
  budget: EvalBudget,
  cases: { run: number; total: number },
): string {
  const cap = budget.maxTokens === null ? "no cap" : `cap ${budget.maxTokens}`;
  const stopped = budget.isExhausted() ? " — **stopped on the token cap**" : "";
  return `\n_Spend: ${cases.run} of ${cases.total} cases; ${budget.reserved()} tokens reserved (${cap})${stopped}._\n`;
}

/** Reads `--max-cases <n>`, `--max-tokens <n>` and `--claim-judge`. */
export function parseEvalCaps(argv: string[]): EvalCaps {
  const caps: EvalCaps = { claimJudge: argv.includes("--claim-judge") };
  for (const flag of ["--max-cases", "--max-tokens"] as const) {
    const index = argv.indexOf(flag);
    if (index === -1) continue;
    const value = Number(argv[index + 1]);
    if (!Number.isInteger(value) || value < 1 || value > CAP_LIMITS[flag]) {
      throw new Error(
        `${flag} must be an integer from 1 to ${CAP_LIMITS[flag]}`,
      );
    }
    if (flag === "--max-cases") caps.maxCases = value;
    else caps.maxTokens = value;
  }
  return caps;
}

/** Any cap or the claim judge makes a run report only (no gate, baseline or trend). */
export function isCappedRun(caps: EvalCaps, budget: EvalBudget): boolean {
  return (
    caps.maxCases !== undefined ||
    caps.maxTokens !== undefined ||
    caps.claimJudge ||
    budget.isExhausted()
  );
}

// The budget core lives in eval-budget.ts (no fixture imports: the API
// router reaches it through the scenario runner).
export * from "./eval-budget";
