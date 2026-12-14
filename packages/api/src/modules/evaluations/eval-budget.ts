import type { IModelGateway } from "../core/contracts/model-gateway";

/**
 * Spend cap for live (paid) eval runs (issues #602, #604): a case cap and a
 * token cap on chat and judge generations. Each gateway call reserves a
 * conservative prompt estimate (2 characters a token, Arabic included) plus
 * its full output allowance before it runs. Query rewrites run outside the
 * gateway and are charged after they run, so the cap can be passed by at
 * most one rewrite. Embeddings (retrieval, seeding) are not counted: they
 * cost a small fraction of generation and are bounded by the case cap.
 */

const BUDGET_ERROR = "EvalBudgetExceededError";
/** Characters a token, low on purpose: Arabic takes more tokens than English. */
const CHARS_PER_TOKEN = 2;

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

/** Prompt tokens to reserve: over the real count for English and Arabic. */
export function reserveEstimate(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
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
      reserve(reserveEstimate(prompt) + input.maxTokens);
      return gateway.streamText(input);
    },
    ...(generateText && {
      async generateText(input) {
        reserve(
          reserveEstimate(`${input.system}\n${input.prompt}`) +
            input.maxOutputTokens,
        );
        return generateText(input);
      },
    }),
  };
}

/** The first `maxCases` items (all when uncapped). */
export function capCases<T>(items: readonly T[], maxCases?: number): T[] {
  return maxCases === undefined ? [...items] : items.slice(0, maxCases);
}
