/**
 * Live-eval chat provider (issue #136 bake-off). Pure, no env import: the
 * `live_evals` workflow resolves its `provider`, `chat_model` and
 * `cascade_model` inputs here before any eval CLI loads the AI config.
 * Every chat, utility, judge and cascade call then uses the chosen provider;
 * embeddings stay on the platform model so retrieval is the same in every run.
 */

import { parseChatModelId } from "../ai/model-id";
import { builtInModelPrice } from "../ai/pricing";

export const LIVE_EVAL_PROVIDERS = ["openai", "google", "anthropic"] as const;

export type LiveEvalProvider = (typeof LIVE_EVAL_PROVIDERS)[number];

/** The chosen provider's key; the step passes this one secret, never another chat key. */
export const LIVE_EVAL_PROVIDER_KEY: Readonly<
  Record<LiveEvalProvider, string>
> = {
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
};

/** The cheapest built-in priced chat model of each provider (pricing.ts). */
export const LIVE_EVAL_DEFAULT_CHAT_MODEL: Readonly<
  Record<LiveEvalProvider, string>
> = {
  openai: "gpt-4o-mini",
  google: "google:gemini-3.5-flash-lite",
  anthropic: "anthropic:claude-haiku-5-5",
};

/** Cascade cheap model when none is given; none: the cascade is skipped. */
export const LIVE_EVAL_DEFAULT_CASCADE_MODEL: Readonly<
  Record<LiveEvalProvider, string | undefined>
> = {
  openai: "gpt-4.1-nano",
  google: undefined,
  anthropic: undefined,
};

/** Embeddings are not part of the bake-off: OpenAI's in every run. */
export const LIVE_EVAL_EMBEDDING_MODEL = "text-embedding-3-small";

const MODEL_ID = /^[A-Za-z0-9._:/-]{1,64}$/;

export interface LiveEvalProviderInput {
  provider: string | undefined;
  chatModel?: string | undefined;
  cascadeModel?: string | undefined;
}

export interface LiveEvalModels {
  provider: LiveEvalProvider;
  /** The env var holding the chosen chat provider's key. */
  keyEnv: string;
  /** Provider-qualified (bare for OpenAI): AI_CHAT_MODEL and AI_UTILITY_MODEL. */
  chatModel: string;
  /** Empty: no cascade comparison. */
  cascadeModel: string;
  embeddingModel: string;
}

export type LiveEvalProviderResult =
  | { ok: true; models: LiveEvalModels }
  | { ok: false; error: string };

const isLiveEvalProvider = (value: string): value is LiveEvalProvider =>
  (LIVE_EVAL_PROVIDERS as readonly string[]).includes(value);

/**
 * A model id for `provider`: a bare name gets its prefix; a name with
 * another provider's prefix is refused, so no call leaves the chosen one.
 */
function qualifyModel(
  field: string,
  raw: string,
  provider: LiveEvalProvider,
): { ok: true; id: string } | { ok: false; error: string } {
  if (!MODEL_ID.test(raw)) {
    return {
      ok: false,
      error: `${field} must be a model id (letters, digits, . _ : / -, at most 64)`,
    };
  }
  const parsed = parseChatModelId(raw);
  const prefixed = raw !== parsed.name;
  if (prefixed && parsed.provider !== provider) {
    return {
      ok: false,
      error: `${field} ${raw} is a ${parsed.provider} model, not ${provider}`,
    };
  }
  const id = provider === "openai" ? parsed.name : `${provider}:${parsed.name}`;
  // The workflow sets no AI_MODEL_PRICES: an unpriced model would be metered
  // at $0 and corrupt the cost comparison.
  if (!builtInModelPrice(id)) {
    return {
      ok: false,
      error: `${field} ${id} has no built-in price (pricing.ts): add one before comparing it`,
    };
  }
  return { ok: true, id };
}

/** Validates the workflow inputs and applies each provider's defaults. */
export function resolveLiveEvalModels(
  input: LiveEvalProviderInput,
): LiveEvalProviderResult {
  const provider = input.provider?.trim() || "openai";
  if (!isLiveEvalProvider(provider)) {
    return {
      ok: false,
      error: `provider must be one of ${LIVE_EVAL_PROVIDERS.join(", ")} (got '${provider}')`,
    };
  }
  const chatRaw =
    input.chatModel?.trim() || LIVE_EVAL_DEFAULT_CHAT_MODEL[provider];
  const chat = qualifyModel("chat_model", chatRaw, provider);
  if (!chat.ok) return chat;
  const cascadeRaw =
    input.cascadeModel?.trim() || LIVE_EVAL_DEFAULT_CASCADE_MODEL[provider];
  let cascadeModel = "";
  if (cascadeRaw) {
    const cascade = qualifyModel("cascade_model", cascadeRaw, provider);
    if (!cascade.ok) return cascade;
    if (cascade.id !== chat.id) cascadeModel = cascade.id;
  }
  return {
    ok: true,
    models: {
      provider,
      keyEnv: LIVE_EVAL_PROVIDER_KEY[provider],
      chatModel: chat.id,
      cascadeModel,
      embeddingModel: LIVE_EVAL_EMBEDDING_MODEL,
    },
  };
}
