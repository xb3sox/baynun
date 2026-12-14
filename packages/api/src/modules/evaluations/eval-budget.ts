import type { IModelGateway } from "../core/contracts/model-gateway";

/**
 * Spend cap for live (paid) eval runs (issues #602, #604): a case cap and a
 * token cap on chat and judge generations. Each gateway call reserves an
 * upper bound before it runs: the prompt's UTF-8 byte count (a byte-level BPE
 * token is at least one byte, whatever the script, diacritics or emoji) plus
 * message framing, plus its full output allowance, times the model calls a
 * generation can make (2 with the model cascade on). Query rewrites run outside the
 * gateway and are charged after they run, so the cap can be passed by at
 * most one rewrite. Embeddings (retrieval, seeding) are not counted: they
 * cost a small fraction of generation and are bounded by the case cap.
 */

const BUDGET_ERROR = "EvalBudgetExceededError";
/** Chat framing per message (role, separators), generously over the real ~4. */
const FRAMING_TOKENS_PER_MESSAGE = 16;
/** Reply priming and gateway-added instructions (e.g. the cascade's). */
const FRAMING_TOKENS_BASE = 256;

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

/** Prompt tokens to reserve: an upper bound for any script, framing included. */
export function reserveEstimate(messages: readonly string[]): number {
  const bytes = messages.reduce(
    (sum, text) => sum + new TextEncoder().encode(text).length,
    0,
  );
  return (
    bytes + FRAMING_TOKENS_BASE + FRAMING_TOKENS_PER_MESSAGE * messages.length
  );
}

/** Wraps a gateway so every call first reserves its worst case from the budget. */
export function withTokenBudget(
  gateway: IModelGateway,
  budget: EvalBudget,
  /** Model calls one generation can make: 2 when the cascade is configured. */
  callsPerGeneration = 1,
): IModelGateway {
  const reserve = (tokens: number) => {
    const total = tokens * callsPerGeneration;
    if (!budget.tryReserve(total)) throw budgetError(total, budget);
  };
  const generateText = gateway.generateText?.bind(gateway);
  return {
    calculateCost: (model, prompt, completion) =>
      gateway.calculateCost(model, prompt, completion),
    async streamText(input) {
      reserve(
        reserveEstimate([
          input.systemInstructions,
          ...input.messages.map((m) => m.content),
        ]) + input.maxTokens,
      );
      return gateway.streamText(input);
    },
    ...(generateText && {
      async generateText(input) {
        reserve(
          reserveEstimate([input.system, input.prompt]) + input.maxOutputTokens,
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
