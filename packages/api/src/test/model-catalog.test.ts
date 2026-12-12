/**
 * Issue #102: per-agent model choice. The curated list a plan may pick
 * from, the credit multiplier of each model and the fallback model.
 */
import { describe, expect, it, vi } from "vitest";

import { BillingPlan } from "@workspace/billing";
import { logger } from "@workspace/shared/logger";

import { ARABIC_GOLDEN_SET_VERSION } from "../modules/ai/golden-gate";
import {
  agentChatModel,
  CHAT_MODEL_CATALOG,
  chatModelsForPlan,
  creditMultiplier,
  fallbackChatModel,
  isChatModelAllowed,
  lockedChatModelsForPlan,
  planDefaultChatModel,
} from "../modules/ai/model-catalog";
import {
  CHAT_MODEL_PROVIDER_DATA_LOCATION,
  parseChatModelId,
} from "../modules/ai/model-id";
import { modelPrice, resolveAiConfig } from "../modules/ai/provider";

import type { GoldenSetRun } from "../modules/ai/golden-gate";
import type { ChatModelEntry } from "../modules/ai/model-catalog";

const openai = resolveAiConfig({ OPENAI_API_KEY: "k" });

describe("creditMultiplier", () => {
  it("is 1 for the platform model and models no dearer than it", () => {
    expect(creditMultiplier("gpt-4o-mini", openai)).toBe(1);
    expect(creditMultiplier("gpt-4.1-nano", openai)).toBe(1);
  });

  it("weights a larger model by its price against the platform model", () => {
    // (2.5 + 10) / (0.15 + 0.6) = 16.67, rounded up.
    expect(creditMultiplier("gpt-4o", openai)).toBe(17);
  });

  it("uses operator prices and never goes below 1", () => {
    const config = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_MODEL_PRICES: "big=1.5/6,free=0/0",
    });
    expect(creditMultiplier("big", config)).toBe(10);
    expect(creditMultiplier("free", config)).toBe(1);
  });

  it("is 1 for an unpriced model (never guessed)", () => {
    expect(creditMultiplier("mystery-model", openai)).toBe(1);
  });
});

describe("plan model picker", () => {
  it("limits the free plan to the small models", () => {
    const free = chatModelsForPlan(BillingPlan.FREE, openai).map(
      (m) => m.model,
    );
    expect(free).toContain("gpt-4o-mini");
    expect(free).not.toContain("gpt-4o");
    expect(isChatModelAllowed("gpt-4o", BillingPlan.FREE, openai)).toBe(false);
  });

  it("opens larger models to paid plans, with their multiplier", () => {
    for (const plan of [BillingPlan.STARTER, BillingPlan.GROWTH]) {
      expect(isChatModelAllowed("gpt-4o", plan, openai)).toBe(true);
    }
    const premium = chatModelsForPlan(BillingPlan.STARTER, openai);
    expect(premium.find((m) => m.model === "gpt-4o")?.creditMultiplier).toBe(
      17,
    );
  });

  it("rejects models outside the curated list on every plan", () => {
    expect(isChatModelAllowed("o1-pro", BillingPlan.GROWTH, openai)).toBe(
      false,
    );
  });

  it("offers only the platform model when it is pinned or not OpenAI", () => {
    const pinned = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_CHAT_MODEL: "gpt-4.1-nano",
    });
    expect(
      chatModelsForPlan(BillingPlan.GROWTH, pinned).map((m) => m.model),
    ).toEqual(["gpt-4.1-nano"]);
    const local = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_BASE_URL: "http://localhost:11434/v1",
      AI_CHAT_MODEL: "qwen3:4b",
    });
    expect(isChatModelAllowed("qwen3:4b", BillingPlan.FREE, local)).toBe(true);
    expect(isChatModelAllowed("gpt-4o", BillingPlan.GROWTH, local)).toBe(false);
  });
});

describe("picker extras (issue #416)", () => {
  it("lists the catalog models above the plan, which the picker locks", () => {
    const locked = lockedChatModelsForPlan(BillingPlan.FREE, openai);
    expect(locked).toEqual([
      {
        model: "gpt-4o",
        provider: "openai",
        dataLocation: "us",
        creditMultiplier: 17,
      },
    ]);
    expect(lockedChatModelsForPlan(BillingPlan.STARTER, openai)).toEqual([]);
  });

  it("locks nothing when only the platform model is offered", () => {
    const pinned = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_CHAT_MODEL: "gpt-4.1-nano",
    });
    expect(lockedChatModelsForPlan(BillingPlan.FREE, pinned)).toEqual([]);
  });

  it("names the plan default: the model an off-plan stored model gets", () => {
    expect(planDefaultChatModel(BillingPlan.FREE, openai)).toBe("gpt-4o-mini");
    expect(planDefaultChatModel(BillingPlan.FREE, openai)).toBe(
      agentChatModel("gpt-4o", BillingPlan.FREE, openai),
    );
  });
});

describe("fallbackChatModel", () => {
  it("falls back to the platform model when another model answers", () => {
    expect(fallbackChatModel("gpt-4o", openai)).toBe("gpt-4o-mini");
  });

  it("has no fallback when the platform model already answers", () => {
    expect(fallbackChatModel("gpt-4o-mini", openai)).toBeUndefined();
  });
});

describe("agentChatModel", () => {
  it("keeps a stored model the plan allows", () => {
    expect(agentChatModel("gpt-4o", BillingPlan.STARTER, openai)).toBe(
      "gpt-4o",
    );
    expect(agentChatModel(undefined, BillingPlan.FREE, openai)).toBe(
      "gpt-4o-mini",
    );
  });

  it("gives a model outside the catalog or plan the plan default, with a warning", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    expect(agentChatModel("gpt-4.1", BillingPlan.GROWTH, openai)).toBe(
      "gpt-4o-mini",
    );
    expect(agentChatModel("gpt-4o", BillingPlan.FREE, openai)).toBe(
      "gpt-4o-mini",
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ storedModel: "gpt-4.1", model: "gpt-4o-mini" }),
      expect.any(String),
    );
    warn.mockRestore();
  });

  it("treats an unknown plan as the free plan (no silent upgrade)", () => {
    expect(agentChatModel("gpt-4o", undefined, openai)).toBe("gpt-4o-mini");
  });

  it("lets the pinned platform model answer without a warning", () => {
    const pinned = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_CHAT_MODEL: "gpt-4.1-nano",
    });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    expect(agentChatModel("gpt-4o", BillingPlan.FREE, pinned)).toBe(
      "gpt-4.1-nano",
    );
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

/**
 * Issue #534: provider-qualified models (Anthropic, Google, a self-hosted
 * OpenAI-compatible endpoint). A provider counts only when its key or base
 * URL is set, and a non-OpenAI model only after a recorded passing run on
 * the Arabic golden set.
 */
const passingRun = (provider: string): GoldenSetRun => ({
  datasetVersion: ARABIC_GOLDEN_SET_VERSION,
  generationMode: `live-${provider}`,
  ranAt: "2026-12-01T00:00:00.000Z",
  grounding: 0.95,
  refusal: 0.97,
  languageMatch: 1,
});
const ids = (options: { model: string }[]) => options.map((m) => m.model);

describe("provider-qualified catalog (issue #534)", () => {
  const allProviders = resolveAiConfig({
    OPENAI_API_KEY: "k",
    ANTHROPIC_API_KEY: "a",
    GOOGLE_GENERATIVE_AI_API_KEY: "g",
    AI_COMPAT_BASE_URL: "http://vllm.internal:8000/v1",
    AI_MODEL_PRICES: "compat:humain-ai/ALLaM-7B-Instruct-preview=0.2/0.2",
  });
  const evaluated: ChatModelEntry[] = CHAT_MODEL_CATALOG.map((entry) => {
    const { provider } = parseChatModelId(entry.id);
    return provider === "openai"
      ? entry
      : { ...entry, goldenRun: passingRun(provider) };
  });

  it("lists Anthropic, Google and self-hosted Arabic models by qualified id", () => {
    const providers = new Set(
      CHAT_MODEL_CATALOG.map((entry) => parseChatModelId(entry.id).provider),
    );
    expect([...providers].sort()).toEqual([
      "anthropic",
      "compat",
      "google",
      "openai",
    ]);
    // Stored models from today stay valid: OpenAI keeps its bare names.
    expect(ids(CHAT_MODEL_CATALOG.map((e) => ({ model: e.id })))).toEqual(
      expect.arrayContaining(["gpt-4.1-nano", "gpt-4o-mini", "gpt-4o"]),
    );
  });

  it("gives every entry a price, a credit multiplier and a minimum plan", () => {
    for (const entry of CHAT_MODEL_CATALOG) {
      expect(Object.values(BillingPlan)).toContain(entry.minPlan);
      const { provider } = parseChatModelId(entry.id);
      // Self-hosted models are priced by the operator (AI_MODEL_PRICES).
      if (provider === "compat") continue;
      expect(modelPrice(entry.id, allProviders)).toBeDefined();
      expect(creditMultiplier(entry.id, allProviders)).toBeGreaterThanOrEqual(
        1,
      );
    }
    // (2 + 10) / (0.15 + 0.6) = 16.
    expect(creditMultiplier("anthropic:claude-sonnet-5-5", allProviders)).toBe(
      16,
    );
    // Cheaper than the platform model: never below 1.
    expect(creditMultiplier("anthropic:claude-haiku-5-5", allProviders)).toBe(
      1,
    );
  });

  it("refuses a non-OpenAI model without a recorded passing golden-set run", () => {
    expect(
      isChatModelAllowed(
        "anthropic:claude-haiku-5-5",
        BillingPlan.GROWTH,
        allProviders,
      ),
    ).toBe(false);
    expect(ids(chatModelsForPlan(BillingPlan.GROWTH, allProviders))).toEqual(
      expect.not.arrayContaining(["anthropic:claude-haiku-5-5"]),
    );
    expect(
      ids(lockedChatModelsForPlan(BillingPlan.FREE, allProviders)),
    ).toEqual(["gpt-4o"]);
  });

  it("offers an evaluated model once its provider is configured", () => {
    const premium = ids(
      chatModelsForPlan(BillingPlan.STARTER, allProviders, evaluated),
    );
    expect(premium).toEqual(
      expect.arrayContaining([
        "anthropic:claude-haiku-5-5",
        "google:gemini-3.5-flash-lite",
        "compat:humain-ai/ALLaM-7B-Instruct-preview",
      ]),
    );
    expect(
      isChatModelAllowed(
        "anthropic:claude-haiku-5-5",
        BillingPlan.STARTER,
        allProviders,
        evaluated,
      ),
    ).toBe(true);
    // Above the plan: shown locked, never selectable.
    expect(
      isChatModelAllowed(
        "anthropic:claude-haiku-5-5",
        BillingPlan.FREE,
        allProviders,
        evaluated,
      ),
    ).toBe(false);
    expect(
      ids(lockedChatModelsForPlan(BillingPlan.FREE, allProviders, evaluated)),
    ).toContain("anthropic:claude-haiku-5-5");
    expect(
      chatModelsForPlan(BillingPlan.STARTER, allProviders, evaluated).find(
        (m) => m.model === "google:gemini-3.5-flash-lite",
      ),
    ).toEqual({
      model: "google:gemini-3.5-flash-lite",
      provider: "google",
      dataLocation: "global",
      // (0.3 + 2.5) / 0.75 = 3.73, rounded up.
      creditMultiplier: 4,
    });
  });

  it("hides the models of providers that are not configured", () => {
    const openaiOnly = ids([
      ...chatModelsForPlan(BillingPlan.GROWTH, openai, evaluated),
      ...lockedChatModelsForPlan(BillingPlan.FREE, openai, evaluated),
    ]);
    expect(
      openaiOnly.every((m) => parseChatModelId(m).provider === "openai"),
    ).toBe(true);
    expect(
      isChatModelAllowed(
        "anthropic:claude-haiku-5-5",
        BillingPlan.GROWTH,
        openai,
        evaluated,
      ),
    ).toBe(false);
  });

  it("hides a self-hosted model until the operator prices it", () => {
    const unpriced = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_COMPAT_BASE_URL: "http://vllm.internal:8000/v1",
    });
    expect(
      ids(chatModelsForPlan(BillingPlan.GROWTH, unpriced, evaluated)),
    ).toEqual(
      expect.not.arrayContaining(["compat:inception42/jais-adapted-13b-chat"]),
    );
  });

  it("accepts the qualified form of a stored OpenAI name", () => {
    expect(
      isChatModelAllowed("openai:gpt-4o", BillingPlan.STARTER, openai),
    ).toBe(true);
    expect(isChatModelAllowed("openai:gpt-4o", BillingPlan.FREE, openai)).toBe(
      false,
    );
  });

  it("still refuses unknown models from every provider", () => {
    for (const model of [
      "anthropic:claude-unknown",
      "google:gemini-unknown",
      "compat:some/model",
      "o1-pro",
    ]) {
      expect(
        isChatModelAllowed(model, BillingPlan.GROWTH, allProviders, evaluated),
      ).toBe(false);
    }
  });

  it("gives a stored model of a provider since removed the plan default", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    expect(
      agentChatModel(
        "anthropic:claude-haiku-5-5",
        BillingPlan.STARTER,
        openai,
        evaluated,
      ),
    ).toBe("gpt-4o-mini");
    expect(
      agentChatModel(
        "anthropic:claude-haiku-5-5",
        BillingPlan.STARTER,
        allProviders,
        evaluated,
      ),
    ).toBe("anthropic:claude-haiku-5-5");
    warn.mockRestore();
  });
});

/** Issue #671: where each provider processes chat data (PDPL). */
describe("provider data location (issue #671)", () => {
  it("names where each provider processes chat data", () => {
    expect(CHAT_MODEL_PROVIDER_DATA_LOCATION).toEqual({
      openai: "us",
      anthropic: "us",
      google: "global",
      compat: "self_hosted",
    });
  });

  it("gives each picker option its provider's data location", () => {
    const options = [
      ...chatModelsForPlan(BillingPlan.FREE, openai),
      ...lockedChatModelsForPlan(BillingPlan.FREE, openai),
    ];
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      expect(option.dataLocation).toBe(
        CHAT_MODEL_PROVIDER_DATA_LOCATION[option.provider],
      );
    }
  });

  it("claims no location for a custom AI_BASE_URL endpoint", () => {
    const local = resolveAiConfig({
      AI_BASE_URL: "http://localhost:11434/v1",
      AI_CHAT_MODEL: "qwen3:4b",
    });
    const [option] = chatModelsForPlan(BillingPlan.FREE, local);
    expect(option?.model).toBe("qwen3:4b");
    expect(option?.dataLocation).toBeUndefined();
  });
});
