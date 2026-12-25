/**
 * Chat and utility model prices (issue #228). Pure, no env import: the
 * production configuration guard reads it before any preset loads.
 */

import { canonicalChatModelId } from "./model-id";

export interface ModelPrice {
  /** USD per 1M input (prompt) tokens. */
  inputUsd: number;
  /** USD per 1M output (completion) tokens. */
  outputUsd: number;
}

export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_CHAT_MODEL = "gpt-6-luna";

/**
 * Built-in prices, USD per 1M tokens, by canonical model id (model-id.ts).
 * Self-hosted (`compat:`) models have none: the operator prices them.
 */
const BUILT_IN_PRICES_PER_1M: Readonly<Record<string, ModelPrice>> = {
  "gpt-6-luna": { inputUsd: 0.1, outputUsd: 0.5 },
  "gpt-5.6-luna": { inputUsd: 0.2, outputUsd: 1.2 },
  // Retired by OpenAI (the gpt-4o pair on 14 January 2027): never offered,
  // kept so stored usage stays priced (issue #136).
  "gpt-4.1-nano": { inputUsd: 0.1, outputUsd: 0.4 },
  "gpt-4o-mini": { inputUsd: 0.15, outputUsd: 0.6 },
  "gpt-4o": { inputUsd: 2.5, outputUsd: 10.0 },
  // Issue #534: list prices of the other providers' catalog models.
  // Claude Haiku 5.5: prompts over 100K tokens cost $0.50 / $2.50.
  "anthropic:claude-haiku-5-5": { inputUsd: 0.1, outputUsd: 0.5 },
  "anthropic:claude-sonnet-5-5": { inputUsd: 2, outputUsd: 10 },
  "google:gemini-3.5-flash-lite": { inputUsd: 0.3, outputUsd: 2.5 },
  "deterministic-test": { inputUsd: 0.15, outputUsd: 0.6 },
};

/** Models OpenAI switched off (or will, on 14 January 2027): issue #136. */
const RETIRED_CHAT_MODELS: ReadonlySet<string> = new Set([
  "gpt-4.1-nano",
  "gpt-4o-mini",
  "gpt-4o",
]);

export const isRetiredChatModel = (model: string): boolean =>
  RETIRED_CHAT_MODELS.has(canonicalChatModelId(model));

export function builtInModelPrice(model: string): ModelPrice | undefined {
  const id = canonicalChatModelId(model);
  return Object.hasOwn(BUILT_IN_PRICES_PER_1M, id)
    ? BUILT_IN_PRICES_PER_1M[id]
    : undefined;
}

const PRICE = /^\d+(\.\d+)?$/;
/** USD per 1M tokens; no real model is near it. */
const MAX_PRICE_PER_1M = 1000;

/**
 * Parses AI_MODEL_PRICES: comma-separated `model=input/output` entries, USD
 * per 1M tokens (`qwen3:8b=0.05/0.2,my-model=1/2`). Unset or blank: no
 * operator prices. Returns null when any entry is malformed.
 */
export function parseModelPrices(
  raw: string | undefined,
): ReadonlyMap<string, ModelPrice> | null {
  const prices = new Map<string, ModelPrice>();
  if (!raw?.trim()) return prices;
  for (const entry of raw.split(",")) {
    const at = entry.lastIndexOf("=");
    const model = entry.slice(0, Math.max(at, 0)).trim();
    const [input, output, extra] = entry
      .slice(at + 1)
      .split("/")
      .map((part) => part.trim());
    if (
      at <= 0 ||
      !model ||
      extra !== undefined ||
      !input ||
      !output ||
      !PRICE.test(input) ||
      !PRICE.test(output)
    ) {
      return null;
    }
    const inputUsd = Number(input);
    const outputUsd = Number(output);
    // The cost column is numeric(10,6): a price must stay far below that.
    if (!(inputUsd <= MAX_PRICE_PER_1M && outputUsd <= MAX_PRICE_PER_1M)) {
      return null;
    }
    prices.set(model, { inputUsd, outputUsd });
  }
  return prices;
}
