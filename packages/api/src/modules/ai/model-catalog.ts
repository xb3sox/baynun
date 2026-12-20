import { BillingPlan } from "@workspace/billing";
import { logger } from "@workspace/shared/logger";

import { passesGoldenSet } from "./golden-gate";
import {
  canonicalChatModelId,
  CHAT_MODEL_PROVIDER_DATA_LOCATION,
  parseChatModelId,
} from "./model-id";
import {
  aiConfig,
  isModelProviderConfigured,
  modelPrice,
  resolveChatModel,
} from "./provider";

import type { GoldenSetRun } from "./golden-gate";
import type { ChatModelDataLocation, ChatModelProvider } from "./model-id";
import type { AiConfig } from "./provider";

export interface ChatModelEntry {
  /** Provider-qualified id (model-id.ts); OpenAI's keep their bare names. */
  id: string;
  /** The lowest plan that may pick it. */
  minPlan: BillingPlan;
  /**
   * The model's recorded passing run on the Arabic golden set (issue
   * #534): required before a non-OpenAI model is offered.
   */
  goldenRun?: GoldenSetRun;
}

/**
 * Per-agent model choice (issue #102): the curated chat models an owner may
 * pick and the lowest plan that may pick each. A reply costs its credit
 * multiplier (its price against the platform model's). Any other model
 * name is refused.
 *
 * Issue #534: an entry is offered only when its provider is configured,
 * it has a price (built in, or AI_MODEL_PRICES for self-hosted models) and,
 * outside OpenAI, it passed the Arabic golden set: run
 * `pnpm with-env pnpm --filter @workspace/api eval:ar -- --model <id>` with
 * real keys and paste the printed `goldenRun` here.
 */
export const CHAT_MODEL_CATALOG: readonly ChatModelEntry[] = [
  { id: "gpt-4.1-nano", minPlan: BillingPlan.FREE },
  { id: "gpt-4o-mini", minPlan: BillingPlan.FREE },
  { id: "gpt-4o", minPlan: BillingPlan.STARTER },
  { id: "anthropic:claude-haiku-5-5", minPlan: BillingPlan.STARTER },
  { id: "anthropic:claude-sonnet-5-5", minPlan: BillingPlan.STARTER },
  { id: "google:gemini-3.5-flash-lite", minPlan: BillingPlan.STARTER },
  // Arabic-first models on a self-hosted vLLM (served under their Hugging
  // Face ids); the operator prices them in AI_MODEL_PRICES.
  {
    id: "compat:humain-ai/ALLaM-7B-Instruct-preview",
    minPlan: BillingPlan.STARTER,
  },
  {
    id: "compat:inception42/jais-adapted-13b-chat",
    minPlan: BillingPlan.STARTER,
  },
];

const PLAN_RANK: Readonly<Record<BillingPlan, number>> = {
  [BillingPlan.FREE]: 0,
  [BillingPlan.STARTER]: 1,
  [BillingPlan.GROWTH]: 2,
};

export interface ChatModelOption {
  model: string;
  provider: ChatModelProvider;
  /**
   * Where the provider processes chat data (issue #671). Absent on a custom
   * AI_BASE_URL endpoint: Baynun cannot know where it runs.
   */
  dataLocation?: ChatModelDataLocation;
  creditMultiplier: number;
}

const planRank = (plan: string): number =>
  Object.hasOwn(PLAN_RANK, plan) ? PLAN_RANK[plan as BillingPlan] : 0;

/**
 * Credits one reply of `model` consumes: its price (input + output per 1M
 * tokens) against the platform model's, rounded up, at least 1. Unpriced
 * models count 1; no price is guessed.
 */
export function creditMultiplier(
  model: string,
  config: AiConfig = aiConfig,
): number {
  const price = modelPrice(model, config);
  const base = modelPrice(config.chatModel, config);
  if (!price || !base) return 1;
  const baseUsd = base.inputUsd + base.outputUsd;
  if (baseUsd <= 0) return 1;
  const ratio = (price.inputUsd + price.outputUsd) / baseUsd;
  // Cut float noise before rounding up (1.0000000002 is 1).
  return Math.max(1, Math.ceil(Number(ratio.toFixed(6))));
}

/**
 * Whether stored per-agent models are honoured at all: only on OpenAI
 * itself without a pinned platform model (see `resolveChatModel`).
 */
const storedModelsHonoured = (config: AiConfig) =>
  !config.chatModelPinned && !config.compatibleEndpoint;

/**
 * Whether an entry can be offered at all (issue #534): its provider is
 * configured, it is priced (never metered at 0) and, outside OpenAI, it has
 * a recorded passing golden-set run.
 */
function isEntryAvailable(entry: ChatModelEntry, config: AiConfig): boolean {
  const { provider } = parseChatModelId(entry.id);
  return (
    isModelProviderConfigured(provider, config) &&
    modelPrice(entry.id, config) !== undefined &&
    (provider === "openai" || passesGoldenSet(entry.id, entry.goldenRun))
  );
}

function toOption(model: string, config: AiConfig): ChatModelOption {
  const { provider } = parseChatModelId(model);
  const isCustomEndpoint = provider === "openai" && config.compatibleEndpoint;
  return {
    model,
    provider,
    ...(isCustomEndpoint
      ? {}
      : { dataLocation: CHAT_MODEL_PROVIDER_DATA_LOCATION[provider] }),
    creditMultiplier: creditMultiplier(model, config),
  };
}

const cheapestFirst = (a: ChatModelOption, b: ChatModelOption) =>
  a.creditMultiplier - b.creditMultiplier;

/** The models the picker offers on `plan`, cheapest first. */
export function chatModelsForPlan(
  plan: string,
  config: AiConfig = aiConfig,
  catalog: readonly ChatModelEntry[] = CHAT_MODEL_CATALOG,
): ChatModelOption[] {
  const models = storedModelsHonoured(config)
    ? catalog
        .filter((entry) => isEntryAvailable(entry, config))
        .filter((entry) => planRank(plan) >= planRank(entry.minPlan))
        .map((entry) => entry.id)
    : [config.chatModel];
  return models.map((model) => toOption(model, config)).sort(cheapestFirst);
}

export function isChatModelAllowed(
  model: string,
  plan: string,
  config: AiConfig = aiConfig,
  catalog: readonly ChatModelEntry[] = CHAT_MODEL_CATALOG,
): boolean {
  const id = canonicalChatModelId(model);
  return chatModelsForPlan(plan, config, catalog).some(
    (m) => canonicalChatModelId(m.model) === id,
  );
}

/**
 * Catalog models above `plan`, cheapest first: the picker shows them locked
 * (issue #416). Empty when only the platform model is offered; models the
 * deployment cannot serve (issue #534) are not shown.
 */
export function lockedChatModelsForPlan(
  plan: string,
  config: AiConfig = aiConfig,
  catalog: readonly ChatModelEntry[] = CHAT_MODEL_CATALOG,
): ChatModelOption[] {
  if (!storedModelsHonoured(config)) return [];
  return catalog
    .filter((entry) => isEntryAvailable(entry, config))
    .filter((entry) => planRank(plan) < planRank(entry.minPlan))
    .map((entry) => toOption(entry.id, config))
    .sort(cheapestFirst);
}

/**
 * The model that answers on `plan` when the stored one is outside the
 * catalog or the plan: the platform model if the plan has it, else the
 * plan's cheapest model.
 */
export function planDefaultChatModel(
  plan: string,
  config: AiConfig = aiConfig,
  catalog: readonly ChatModelEntry[] = CHAT_MODEL_CATALOG,
): string {
  const allowed = chatModelsForPlan(plan, config, catalog);
  return allowed.some((m) => m.model === config.chatModel)
    ? config.chatModel
    : (allowed[0]?.model ?? config.chatModel);
}

/**
 * The model that answers when `model`'s provider call fails: the platform
 * model, unless it is the one that failed.
 */
export function fallbackChatModel(
  model: string,
  config: AiConfig = aiConfig,
): string | undefined {
  return model === config.chatModel ? undefined : config.chatModel;
}

const replacedStoredModels = new Set<string>();

/**
 * The model an agent's turn uses on `plan`. A stored model outside the
 * catalog, or above the plan (after a downgrade), gives way to the plan's
 * default model with a logged warning; never a dearer one. An unknown plan
 * counts as free.
 */
export function agentChatModel(
  storedModel: string | null | undefined,
  plan: string | undefined,
  config: AiConfig = aiConfig,
  catalog: readonly ChatModelEntry[] = CHAT_MODEL_CATALOG,
): string {
  const effectivePlan = plan ?? BillingPlan.FREE;
  if (
    !storedModel ||
    !storedModelsHonoured(config) ||
    isChatModelAllowed(storedModel, effectivePlan, config, catalog)
  ) {
    return resolveChatModel(storedModel, config);
  }
  const model = planDefaultChatModel(effectivePlan, config, catalog);
  const key = `${effectivePlan}:${storedModel}`;
  if (!replacedStoredModels.has(key)) {
    replacedStoredModels.add(key);
    logger.warn(
      { storedModel, plan: effectivePlan, model },
      "Stored agent model is not in the plan's catalog: the plan default answers",
    );
  }
  return model;
}
