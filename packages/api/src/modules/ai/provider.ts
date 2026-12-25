import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { wrapLanguageModel } from "ai";

import { EMBEDDING_VECTOR_DIMENSIONS } from "@workspace/db/schema";
import { HttpStatusCode, NodeEnv } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import { parseCascadeAgentIds } from "./model-cascade";
import {
  canonicalChatModelId,
  parseChatModelId,
  turnsThinkingOff,
} from "./model-id";
import {
  builtInModelPrice,
  DEFAULT_CHAT_MODEL,
  parseModelPrices,
} from "./pricing";

import type { ChatModelProvider } from "./model-id";
import type { ModelPrice } from "./pricing";
import type { EmbeddingModel, LanguageModel } from "ai";

type LanguageModelV4 = Extract<LanguageModel, { specificationVersion: "v4" }>;

export { DEFAULT_CHAT_MODEL } from "./pricing";

/**
 * The one place that knows which model provider the platform talks to.
 * Every chat, utility (query rewrite, vision, /api/ai/chat) and embedding
 * call builds its model here; nothing else imports an `@ai-sdk/*` provider.
 * Per-agent chat models may also be Anthropic's, Google's or a self-hosted
 * OpenAI-compatible server's (issue #534, `model-id.ts`).
 *
 * "openai" means any OpenAI-compatible API (OpenAI itself, or a gateway /
 * local server at AI_BASE_URL). "offline" is the deterministic local path
 * (lexical embeddings, quoted answers) used in development and tests.
 * "unconfigured" is production without a provider: chat refuses honestly
 * instead of serving canned answers (audit BASE-01).
 */
export type AiProviderMode = "openai" | "offline" | "unconfigured";

export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small";
/** The model id the offline deterministic embedder reports. */
export const OFFLINE_EMBEDDING_MODEL = "deterministic-test-1536";
/**
 * Size of `document_chunk.embedding`; changing it is a data migration
 * (docs/runbooks/embedding-dimension-migration.md).
 */
export const STORED_EMBEDDING_DIMENSIONS = EMBEDDING_VECTOR_DIMENSIONS;

/** OpenAI embedding models that can be stored (migrations may pick these). */
const OPENAI_EMBEDDING_MODELS = new Set([
  "text-embedding-3-small",
  "text-embedding-3-large",
  "text-embedding-ada-002",
]);

export interface AiEnvInput {
  NODE_ENV?: string;
  OPENAI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_CHAT_PROVIDER?: string;
  AI_CHAT_MODEL?: string;
  AI_UTILITY_MODEL?: string;
  AI_EMBEDDING_PROVIDER?: string;
  AI_EMBEDDING_MODEL?: string;
  AI_EMBEDDING_DIMENSIONS?: string | number;
  AI_MODEL_PRICES?: string;
  AI_CASCADE_MODEL?: string;
  AI_CASCADE_AGENT_IDS?: string;
  ANTHROPIC_API_KEY?: string;
  GOOGLE_GENERATIVE_AI_API_KEY?: string;
  AI_COMPAT_BASE_URL?: string;
  AI_COMPAT_API_KEY?: string;
}

export interface AiConfig {
  baseURL: string;
  /** True when AI_BASE_URL points somewhere other than api.openai.com. */
  compatibleEndpoint: boolean;
  apiKey: string | undefined;
  chatProvider: AiProviderMode;
  chatModel: string;
  /** AI_CHAT_MODEL was set: the platform model overrides stored choices. */
  chatModelPinned: boolean;
  utilityModel: string;
  embeddingProvider: AiProviderMode;
  embeddingModel: string;
  embeddingDimensions: number;
  production: boolean;
  /** Operator prices (AI_MODEL_PRICES); they win over the built-in table. */
  modelPrices: ReadonlyMap<string, ModelPrice>;
  /** AI_MODEL_PRICES is set but malformed. */
  modelPricesInvalid: boolean;
  /** `anthropic:` chat models (issue #534); unset: not offered. */
  anthropicApiKey: string | undefined;
  /** `google:` chat models; unset: not offered. */
  googleApiKey: string | undefined;
  /** `compat:` chat models (vLLM with Jais or ALLaM); unset: not offered. */
  compatBaseURL: string | undefined;
  compatApiKey: string | undefined;
  /** Model cascade (issue #610): the cheap model; unset: off. */
  cascadeModel: string | undefined;
  /** Agents the cascade runs for (AI_CASCADE_AGENT_IDS; `*`: all). */
  cascadeAgentIds: ReadonlySet<string>;
}

const trimmed = (value: string | undefined) => {
  const v = value?.trim();
  return v ? v : undefined;
};

function resolveMode(
  explicit: string | undefined,
  hasKey: boolean,
  production: boolean,
): AiProviderMode {
  const value = trimmed(explicit);
  if (value === "openai" || value === "offline") return value;
  if (hasKey) return "openai";
  // Production never falls back to the deterministic path implicitly.
  return production ? "unconfigured" : "offline";
}

/** Pure: env values (validated or raw strings) to the effective config. */
export function resolveAiConfig(source: AiEnvInput): AiConfig {
  const apiKey = trimmed(source.OPENAI_API_KEY);
  const production = source.NODE_ENV === NodeEnv.PRODUCTION;
  const baseURL = (
    trimmed(source.AI_BASE_URL) ?? OPENAI_DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
  const chatModel = trimmed(source.AI_CHAT_MODEL) ?? DEFAULT_CHAT_MODEL;
  const rawDims = source.AI_EMBEDDING_DIMENSIONS;
  const embeddingDimensions =
    rawDims === undefined || String(rawDims).trim() === ""
      ? STORED_EMBEDDING_DIMENSIONS
      : Number(rawDims);
  const modelPrices = parseModelPrices(source.AI_MODEL_PRICES);
  return {
    baseURL,
    compatibleEndpoint: baseURL !== OPENAI_DEFAULT_BASE_URL,
    apiKey,
    chatProvider: resolveMode(source.AI_CHAT_PROVIDER, !!apiKey, production),
    chatModel,
    chatModelPinned: trimmed(source.AI_CHAT_MODEL) !== undefined,
    utilityModel: trimmed(source.AI_UTILITY_MODEL) ?? chatModel,
    embeddingProvider: resolveMode(
      source.AI_EMBEDDING_PROVIDER,
      !!apiKey,
      production,
    ),
    embeddingModel:
      trimmed(source.AI_EMBEDDING_MODEL) ?? DEFAULT_EMBEDDING_MODEL,
    embeddingDimensions,
    production,
    modelPrices: modelPrices ?? new Map(),
    modelPricesInvalid: modelPrices === null,
    anthropicApiKey: trimmed(source.ANTHROPIC_API_KEY),
    googleApiKey: trimmed(source.GOOGLE_GENERATIVE_AI_API_KEY),
    compatBaseURL: trimmed(source.AI_COMPAT_BASE_URL)?.replace(/\/+$/, ""),
    compatApiKey: trimmed(source.AI_COMPAT_API_KEY),
    cascadeModel: trimmed(source.AI_CASCADE_MODEL),
    cascadeAgentIds: parseCascadeAgentIds(source.AI_CASCADE_AGENT_IDS),
  };
}

/** Contradictions that must stop the process before any request is served. */
export function validateAiConfig(config: AiConfig): string[] {
  const errors: string[] = [];
  if (config.modelPricesInvalid) {
    errors.push(
      "AI_MODEL_PRICES must be comma-separated model=input/output entries (USD per 1M tokens, at most 1000).",
    );
  }
  // A cheap model the deployment cannot call or price would fail turns or
  // meter them at 0 (issue #610).
  if (config.cascadeModel) {
    const { provider } = parseChatModelId(config.cascadeModel);
    if (!isModelProviderConfigured(provider, config)) {
      errors.push(
        `AI_CASCADE_MODEL=${config.cascadeModel}: its provider is not configured.`,
      );
    }
    if (!modelPrice(config.cascadeModel, config)) {
      errors.push(
        `AI_CASCADE_MODEL=${config.cascadeModel} has no price: add it to AI_MODEL_PRICES.`,
      );
    }
  }
  if (config.chatProvider === "openai" && !config.apiKey) {
    errors.push(
      "AI_CHAT_PROVIDER=openai needs OPENAI_API_KEY (any non-empty value for a local OpenAI-compatible server).",
    );
  }
  if (config.embeddingProvider === "openai" && !config.apiKey) {
    errors.push("AI_EMBEDDING_PROVIDER=openai needs OPENAI_API_KEY.");
  }
  if (
    !Number.isInteger(config.embeddingDimensions) ||
    config.embeddingDimensions !== STORED_EMBEDDING_DIMENSIONS
  ) {
    errors.push(
      `AI_EMBEDDING_DIMENSIONS=${String(config.embeddingDimensions)} does not match the stored vector column (vector(${STORED_EMBEDDING_DIMENSIONS})). ` +
        `Use an embedding model that returns ${STORED_EMBEDDING_DIMENSIONS} dimensions, or AI_EMBEDDING_PROVIDER=offline. ` +
        "Changing the stored dimension is a data migration: docs/runbooks/embedding-dimension-migration.md.",
    );
  }
  return errors;
}

export const aiConfig: AiConfig = resolveAiConfig(env);

// Fail fast: a wrong-sized embedding model or a provider without a key must
// never reach a request. Not skippable: these are contradictions, not gaps.
{
  const errors = validateAiConfig(aiConfig);
  if (errors.length > 0) {
    throw new Error(
      `Invalid AI provider configuration:\n- ${errors.join("\n- ")}`,
    );
  }
}

export function createAiProvider(
  config: AiConfig = aiConfig,
  options: { fetch?: typeof globalThis.fetch } = {},
) {
  return createOpenAI({
    baseURL: config.baseURL,
    apiKey: config.apiKey,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}

/**
 * Whether a chat model provider can be called: OpenAI is the platform's
 * own (its absence is the offline / unconfigured mode); the others need
 * their key, or the self-hosted server's base URL.
 */
export function isModelProviderConfigured(
  provider: ChatModelProvider,
  config: AiConfig = aiConfig,
): boolean {
  switch (provider) {
    case "openai":
      return true;
    case "anthropic":
      return !!config.anthropicApiKey;
    case "google":
      return !!config.googleApiKey;
    case "compat":
      return !!config.compatBaseURL;
  }
}

/**
 * The model with thinking off on every call, unless a call asks for it.
 * Claude also gets no temperature: Haiku 5.5's guide says to omit it.
 */
function withoutThinking(
  model: LanguageModelV4,
  provider: ChatModelProvider,
): LanguageModelV4 {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => ({
        ...params,
        reasoning:
          params.reasoning === undefined ||
          params.reasoning === "provider-default"
            ? "none"
            : params.reasoning,
        ...(provider === "anthropic" && { temperature: undefined }),
      }),
    },
  });
}

/**
 * A chat model by (provider-qualified) name. OpenAI itself keeps the
 * Responses API the SDK defaults to; compatible servers (Ollama, vLLM,
 * gateways, the `compat:` endpoint) get Chat Completions, the endpoint they
 * all implement. Throws for a provider that is not configured: the catalog
 * never offers its models.
 */
export function resolveLanguageModel(
  modelName: string,
  config: AiConfig = aiConfig,
  options: { fetch?: typeof globalThis.fetch } = {},
): LanguageModel {
  const { provider } = parseChatModelId(modelName);
  const model = createLanguageModel(modelName, config, options);
  // Another server behind AI_BASE_URL may not know the setting.
  const isOwnEndpoint = provider !== "openai" || !config.compatibleEndpoint;
  return isOwnEndpoint && turnsThinkingOff(modelName)
    ? withoutThinking(model, provider)
    : model;
}

function createLanguageModel(
  modelName: string,
  config: AiConfig,
  options: { fetch?: typeof globalThis.fetch },
): LanguageModelV4 {
  const { provider, name } = parseChatModelId(modelName);
  if (!isModelProviderConfigured(provider, config)) {
    throw new Error(
      `Chat model provider "${provider}" is not configured (model ${modelName})`,
    );
  }
  const fetch = options.fetch ? { fetch: options.fetch } : {};
  switch (provider) {
    case "anthropic":
      return createAnthropic({ apiKey: config.anthropicApiKey, ...fetch })(
        name,
      );
    case "google":
      return createGoogleGenerativeAI({
        apiKey: config.googleApiKey,
        ...fetch,
      })(name);
    case "compat":
      return createOpenAICompatible({
        name: "compat",
        baseURL: config.compatBaseURL ?? "",
        apiKey: config.compatApiKey,
        // Usage in the stream, so self-hosted turns are metered.
        includeUsage: true,
        ...fetch,
      }).chatModel(name);
    case "openai": {
      const openai = createAiProvider(config, options);
      return config.compatibleEndpoint ? openai.chat(name) : openai(name);
    }
  }
}

export function resolveEmbeddingModel(
  modelName: string,
  config: AiConfig = aiConfig,
  options: { fetch?: typeof globalThis.fetch } = {},
): EmbeddingModel {
  return createAiProvider(config, options).embedding(modelName);
}

/** Only OpenAI's text-embedding-3 models accept a `dimensions` parameter. */
export function supportsDimensionsOption(modelName: string): boolean {
  return modelName.startsWith("text-embedding-3-");
}

/**
 * The model a source is (re)indexed with. A source migrated to another
 * OpenAI embedding model keeps it on api.openai.com; anything else uses the
 * platform model (the column default is not a choice anyone made).
 */
export function resolveSourceEmbeddingModel(
  sourceModel: string | null | undefined,
  config: AiConfig = aiConfig,
): string {
  if (
    !config.compatibleEndpoint &&
    sourceModel &&
    sourceModel !== DEFAULT_EMBEDDING_MODEL &&
    OPENAI_EMBEDDING_MODELS.has(sourceModel)
  ) {
    return sourceModel;
  }
  return config.embeddingModel;
}

/**
 * The model a ready source's vectors must come from to be reused or queried
 * with the configured provider: the offline model offline, else the model
 * ingestion would (re)index it with.
 */
export function expectedSourceEmbeddingModel(
  sourceModel: string | null | undefined,
  config: AiConfig = aiConfig,
): string {
  return isEmbeddingLive(config)
    ? resolveSourceEmbeddingModel(sourceModel, config)
    : OFFLINE_EMBEDDING_MODEL;
}

/**
 * Stored vectors are only comparable with query vectors from the same
 * embedding space: a source labelled with another model (offline vs live,
 * or another live model) must be re-indexed or migrated first.
 */
export function isSourceEmbeddingCompatible(
  sourceModel: string | null | undefined,
  config: AiConfig = aiConfig,
): boolean {
  return (
    !!sourceModel &&
    sourceModel === expectedSourceEmbeddingModel(sourceModel, config)
  );
}

/**
 * Where vectors were embedded, stored next to the model name (issue #199):
 * the same model name served by another endpoint (another Ollama box, a
 * gateway) is another embedding space.
 */
export interface EmbeddingOrigin {
  /** "openai" (any OpenAI-compatible API) or "offline" (lexical); null: unknown. */
  embeddingProvider: string | null;
  /** The API host for "openai", null offline. Never a key or path. */
  embeddingEndpoint: string | null;
}

/** The host (and port) of an API base URL: no credentials, path or query. */
export function embeddingEndpointHost(baseURL: string): string {
  try {
    return new URL(baseURL).host;
  } catch {
    return baseURL.trim().toLowerCase();
  }
}

/** The origin of vectors the configured embedding provider writes. */
export interface ConfiguredEmbeddingOrigin extends EmbeddingOrigin {
  embeddingProvider: "openai" | "offline";
}

/** The origin new vectors get from the configured embedding provider. */
export function configuredEmbeddingOrigin(
  config: AiConfig = aiConfig,
): ConfiguredEmbeddingOrigin {
  return isEmbeddingLive(config)
    ? {
        embeddingProvider: "openai",
        embeddingEndpoint: embeddingEndpointHost(config.baseURL),
      }
    : { embeddingProvider: "offline", embeddingEndpoint: null };
}

/**
 * Stored vectors can be reused or queried only when they came from the
 * configured provider and endpoint. An unknown origin (null) never matches.
 */
export function isConfiguredEmbeddingOrigin(
  stored: EmbeddingOrigin,
  config: AiConfig = aiConfig,
): boolean {
  const expected = configuredEmbeddingOrigin(config);
  return (
    stored.embeddingProvider === expected.embeddingProvider &&
    stored.embeddingEndpoint === expected.embeddingEndpoint
  );
}

const replacedUnpricedModels = new Set<string>();
const replacedUnconfiguredModels = new Set<string>();

/**
 * The model a chat turn uses. A stored per-version model name (an OpenAI
 * name, set through the agents API) is kept on api.openai.com when no
 * platform model is pinned, so existing deployments behave as before. With
 * AI_CHAT_MODEL set, or any compatible endpoint, the platform model answers;
 * per-agent choice with allow-lists is #102.
 */
export function resolveChatModel(
  storedModel: string | null | undefined,
  config: AiConfig = aiConfig,
): string {
  if (config.chatModelPinned || config.compatibleEndpoint || !storedModel) {
    return config.chatModel;
  }
  // Issue #534: a stored model whose provider key was removed since.
  const { provider } = parseChatModelId(storedModel);
  if (!isModelProviderConfigured(provider, config)) {
    if (!replacedUnconfiguredModels.has(storedModel)) {
      replacedUnconfiguredModels.add(storedModel);
      logger.warn(
        { storedModel, provider, model: config.chatModel },
        "Stored agent model's provider is not configured: the platform model answers",
      );
    }
    return config.chatModel;
  }
  // Production never meters a turn at cost 0 (issue #228): a stored model
  // without a price gives way to the platform model, whose price the
  // startup guard checked.
  if (config.production && !modelPrice(storedModel, config)) {
    if (!replacedUnpricedModels.has(storedModel)) {
      replacedUnpricedModels.add(storedModel);
      logger.warn(
        { storedModel, model: config.chatModel },
        "Stored agent model has no price: the platform model answers (add it to AI_MODEL_PRICES to use it)",
      );
    }
    return config.chatModel;
  }
  return storedModel;
}

/**
 * A model's price: the operator's (AI_MODEL_PRICES) first, else built in.
 * `openai:gpt-4o` is priced as `gpt-4o`.
 */
export function modelPrice(
  model: string,
  config: AiConfig = aiConfig,
): ModelPrice | undefined {
  return (
    config.modelPrices.get(model) ??
    config.modelPrices.get(canonicalChatModelId(model)) ??
    builtInModelPrice(model)
  );
}

export const isChatLive = (config: AiConfig = aiConfig) =>
  config.chatProvider === "openai";
export const isEmbeddingLive = (config: AiConfig = aiConfig) =>
  config.embeddingProvider === "openai";
/**
 * Both chat and embeddings run the deterministic offline path on purpose, so
 * no turn can reach a paid model. The widget chat says so in `X-Ai-Offline`
 * for the staging load test's spend check (#708).
 */
export const isAiOffline = (config: AiConfig = aiConfig) =>
  config.chatProvider === "offline" && config.embeddingProvider === "offline";

/** Production without a chat provider: a translated 503, never a fake answer. */
export function assistantNotConfiguredError(): HttpException {
  return new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
    code: "common:error.assistantNotConfigured",
  });
}

export function assertChatConfigured(config: AiConfig = aiConfig): void {
  if (config.chatProvider === "unconfigured") {
    throw assistantNotConfiguredError();
  }
}
