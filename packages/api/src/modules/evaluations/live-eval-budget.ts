import { logger } from "@workspace/shared/logger";

import { estimateTokens } from "../knowledge/chunker";
import {
  createLexicalClaimVerifier,
  judgeAnswerFaithfulness,
  summarizeFaithfulness,
} from "./faithfulness-judge";

import type { IModelGateway } from "../core/contracts/model-gateway";
import type {
  ClaimVerifier,
  FaithfulnessInput,
  FaithfulnessResult,
  FaithfulnessSummary,
} from "./faithfulness-judge";

/**
 * Spend cap for live (paid) eval runs (issues #602, #604): a case cap and a
 * token cap. Each model call reserves its prompt estimate plus its full
 * output allowance before it runs, so the reserved total is an upper bound
 * on the tokens billed. Calls outside the gateway (the first-turn query
 * rewrite) are charged after they run, so the cap can be passed by at most
 * one such small call.
 */

const BUDGET_ERROR = "EvalBudgetExceededError";
/** Output allowance of the claim judge: one word. */
const JUDGE_MAX_OUTPUT_TOKENS = 5;
const JUDGE_TIMEOUT_MS = 30_000;

export interface EvalBudget {
  /** null: no token cap. */
  maxTokens: number | null;
  /** Tokens reserved so far (an upper bound on what was billed). */
  reserved(): number;
  /** Reserves `tokens`; false (and nothing reserved) when it would pass the cap. */
  tryReserve(tokens: number): boolean;
  /** Records tokens already spent outside the gateway (query rewrite). */
  charge(tokens: number): void;
  /** A reservation was refused: the run stopped on the cap. */
  isExhausted(): boolean;
}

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

export function createEvalBudget(maxTokens?: number): EvalBudget {
  let reserved = 0;
  let exhausted = false;
  const cap = maxTokens ?? null;
  return {
    maxTokens: cap,
    reserved: () => reserved,
    tryReserve(tokens) {
      if (cap !== null && reserved + tokens > cap) {
        exhausted = true;
        return false;
      }
      reserved += tokens;
      return true;
    },
    charge(tokens) {
      reserved += tokens;
      if (cap !== null && reserved >= cap) exhausted = true;
    },
    isExhausted: () => exhausted,
  };
}

export function isEvalBudgetError(error: unknown): boolean {
  return error instanceof Error && error.name === BUDGET_ERROR;
}

/** The error a capped run stops on; runners catch it and score what is done. */
export function budgetStop(message = "Eval token cap reached"): Error {
  const error = new Error(message);
  error.name = BUDGET_ERROR;
  return error;
}

function budgetError(tokens: number, budget: EvalBudget): Error {
  return budgetStop(
    `Eval token cap reached: ${budget.reserved()} of ${budget.maxTokens} reserved, the next call needs ${tokens}`,
  );
}

/** Wraps a gateway so every call first reserves its worst case from the budget. */
export function withTokenBudget(
  gateway: IModelGateway,
  budget: EvalBudget,
): IModelGateway {
  const reserve = (tokens: number) => {
    if (!budget.tryReserve(tokens)) throw budgetError(tokens, budget);
  };
  const generateText = gateway.generateText?.bind(gateway);
  return {
    calculateCost: (model, prompt, completion) =>
      gateway.calculateCost(model, prompt, completion),
    async streamText(input) {
      const prompt = [
        input.systemInstructions,
        ...input.messages.map((m) => m.content),
      ].join("\n");
      reserve(estimateTokens(prompt) + input.maxTokens);
      return gateway.streamText(input);
    },
    ...(generateText && {
      async generateText(input) {
        reserve(
          estimateTokens(`${input.system}\n${input.prompt}`) +
            input.maxOutputTokens,
        );
        return generateText(input);
      },
    }),
  };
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
    async verify({ claim, sources }) {
      const result = await gateway.generateText?.({
        workspaceId: input.workspaceId,
        model: input.model,
        system:
          "You check one claim against source excerpts. Reply SUPPORTED only if the excerpts state everything the claim says; otherwise reply UNSUPPORTED. Reply with that one word.",
        prompt: `Sources:\n${sources.map((s, i) => `[${i + 1}] ${s}`).join("\n")}\n\nClaim: ${claim}`,
        maxOutputTokens: JUDGE_MAX_OUTPUT_TOKENS,
        timeoutMs: JUDGE_TIMEOUT_MS,
      });
      const verdict = parseJudgeVerdict(result?.text ?? null);
      if (verdict === null) {
        throw new Error(`The claim judge gave no verdict: ${result?.text}`);
      }
      return { supported: verdict };
    },
  };
}

/** SUPPORTED → true, UNSUPPORTED → false, anything else → null. */
export function parseJudgeVerdict(text: string | null): boolean | null {
  const word = text
    ?.trim()
    .toUpperCase()
    .match(/^[A-Z]+/)?.[0];
  if (word === "SUPPORTED") return true;
  if (word === "UNSUPPORTED") return false;
  return null;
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
  return [
    `### ${title}`,
    "",
    `- **Judge:** \`${report.judgeMode}\``,
    `- **Answers judged:** ${summary.answers} (skipped: ${report.skipped})`,
    `- **Claims:** ${summary.claims}, unsupported: ${summary.unsupportedClaims}`,
    `- **Unsupported-claim rate:** ${summary.unsupportedClaimRate.toFixed(4)}`,
    `- **Claim faithfulness:** ${summary.faithfulness.toFixed(4)}`,
    `- **Inline verification proposed (< 0.95):** ${summary.inlineVerificationProposed ? "yes" : "no"}`,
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
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`${flag} must be a positive integer`);
    }
    if (flag === "--max-cases") caps.maxCases = value;
    else caps.maxTokens = value;
  }
  return caps;
}

/** The first `maxCases` items (all when uncapped). */
export function capCases<T>(items: readonly T[], maxCases?: number): T[] {
  return maxCases === undefined ? [...items] : items.slice(0, maxCases);
}
