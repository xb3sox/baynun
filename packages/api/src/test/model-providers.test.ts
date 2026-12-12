/**
 * Issue #534: chat models from Anthropic, Google and a self-hosted
 * OpenAI-compatible endpoint (Jais or ALLaM on vLLM), behind the same
 * gateway. No network and no paid provider: requests go to a fake fetch
 * that refuses them, and answers come from mock language models.
 */
import { generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import { logger } from "@workspace/shared/logger";

import {
  ARABIC_GOLDEN_SET_VERSION,
  GOLDEN_PASS_THRESHOLDS,
  goldenRunFromReport,
  goldenRunGenerationMode,
  goldenSetFailures,
  passesGoldenSet,
} from "../modules/ai/golden-gate";
import { CHAT_MODEL_CATALOG } from "../modules/ai/model-catalog";
import { canonicalChatModelId, parseChatModelId } from "../modules/ai/model-id";
import {
  isModelProviderConfigured,
  OPENAI_DEFAULT_BASE_URL,
  resolveAiConfig,
  resolveChatModel,
  resolveLanguageModel,
} from "../modules/ai/provider";
import { createVercelModelGateway } from "../modules/chat/model-gateway";
import {
  loadArabicDialectSet,
  scoreArabicDialectRun,
} from "../modules/evaluations/golden-arabic";

import type { GoldenSetRun } from "../modules/ai/golden-gate";
import type { StreamGenerationInput } from "../modules/core/contracts";

const HAIKU = "anthropic:claude-haiku-5-5";
const CLAUDE_MODELS = CHAT_MODEL_CATALOG.map((entry) => entry.id).filter(
  (id) => parseChatModelId(id).provider === "anthropic",
);
const GEMINI = "google:gemini-3.5-flash-lite";
const ALLAM = "compat:humain-ai/ALLaM-7B-Instruct-preview";

const allProviders = resolveAiConfig({
  OPENAI_API_KEY: "sk-openai",
  ANTHROPIC_API_KEY: "sk-ant",
  GOOGLE_GENERATIVE_AI_API_KEY: "g-key",
  AI_COMPAT_BASE_URL: "http://vllm.internal:8000/v1/",
  AI_COMPAT_API_KEY: "vllm-key",
});

/** Records each provider request; answers 400 so nothing is retried or sent. */
function capture() {
  const requests: { url: string; headers: Headers; body: string }[] = [];
  const fetchSpy = vi.fn<typeof fetch>((input, init) => {
    requests.push({
      url: String(input instanceof Request ? input.url : input),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    });
    return Promise.resolve(
      new Response('{"error":{"message":"refused by test"}}', {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
    );
  });
  return { requests, fetch: fetchSpy };
}

async function sendOnce(model: string, config = allProviders) {
  const spy = capture();
  await expect(
    generateText({
      model: resolveLanguageModel(model, config, { fetch: spy.fetch }),
      prompt: "مرحبا",
      maxRetries: 0,
    }),
  ).rejects.toBeInstanceOf(Error);
  expect(spy.requests).toHaveLength(1);
  const [request] = spy.requests;
  if (!request) throw new Error("no request");
  return request;
}

describe("provider-qualified model ids", () => {
  it("reads the provider prefix; a bare name stays OpenAI's", () => {
    expect(parseChatModelId(HAIKU)).toEqual({
      provider: "anthropic",
      name: "claude-haiku-5-5",
    });
    expect(parseChatModelId(ALLAM)).toEqual({
      provider: "compat",
      name: "humain-ai/ALLaM-7B-Instruct-preview",
    });
    expect(parseChatModelId("gpt-4o")).toEqual({
      provider: "openai",
      name: "gpt-4o",
    });
    // Ollama tags are not provider prefixes.
    expect(parseChatModelId("qwen3:4b")).toEqual({
      provider: "openai",
      name: "qwen3:4b",
    });
  });

  it("stores OpenAI models under the bare names agents already have", () => {
    expect(canonicalChatModelId("openai:gpt-4o")).toBe("gpt-4o");
    expect(canonicalChatModelId("gpt-4o")).toBe("gpt-4o");
    expect(canonicalChatModelId(GEMINI)).toBe(GEMINI);
  });
});

describe("provider configuration", () => {
  it("counts a provider only when its key or base URL is set", () => {
    const openaiOnly = resolveAiConfig({ OPENAI_API_KEY: "k" });
    expect(isModelProviderConfigured("openai", openaiOnly)).toBe(true);
    for (const provider of ["anthropic", "google", "compat"] as const) {
      expect(isModelProviderConfigured(provider, openaiOnly)).toBe(false);
      expect(isModelProviderConfigured(provider, allProviders)).toBe(true);
    }
    // A key alone is no endpoint for a self-hosted model.
    expect(
      isModelProviderConfigured(
        "compat",
        resolveAiConfig({ AI_COMPAT_API_KEY: "k" }),
      ),
    ).toBe(false);
  });

  it("answers with the platform model when a stored model's provider is gone", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const openaiOnly = resolveAiConfig({ OPENAI_API_KEY: "k" });
    expect(resolveChatModel(HAIKU, openaiOnly)).toBe("gpt-4o-mini");
    expect(resolveChatModel(HAIKU, allProviders)).toBe(HAIKU);
    warn.mockRestore();
  });

  it("refuses to build a model for a provider that is not configured", () => {
    expect(() =>
      resolveLanguageModel(HAIKU, resolveAiConfig({ OPENAI_API_KEY: "k" })),
    ).toThrow(/anthropic/i);
  });
});

describe("provider requests (fake fetch, no network)", () => {
  it("sends Anthropic models to the Messages API with the Anthropic key", async () => {
    const request = await sendOnce(HAIKU);
    expect(request.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request.headers.get("x-api-key")).toBe("sk-ant");
    expect(JSON.parse(request.body)).toMatchObject({
      model: "claude-haiku-5-5",
    });
  });

  it.each(CLAUDE_MODELS)(
    "never sends sampling settings to %s (current Claude models refuse them)",
    async (model) => {
      const spy = capture();
      await expect(
        generateText({
          model: resolveLanguageModel(model, allProviders, {
            fetch: spy.fetch,
          }),
          prompt: "مرحبا",
          // The chat service always sets one (agent temperature, 0.2).
          temperature: 0.2,
          maxRetries: 0,
        }),
      ).rejects.toBeInstanceOf(Error);
      const body = JSON.parse(spy.requests[0]?.body ?? "{}") as object;
      expect(body).not.toHaveProperty("temperature");
    },
  );

  it("sends Google models to the Gemini API with the Google key", async () => {
    const request = await sendOnce(GEMINI);
    expect(request.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
    );
    expect(request.headers.get("x-goog-api-key")).toBe("g-key");
  });

  it("sends self-hosted models to Chat Completions at the compatible base URL", async () => {
    const request = await sendOnce(ALLAM);
    expect(request.url).toBe("http://vllm.internal:8000/v1/chat/completions");
    expect(request.headers.get("authorization")).toBe("Bearer vllm-key");
    expect(JSON.parse(request.body)).toMatchObject({
      model: "humain-ai/ALLaM-7B-Instruct-preview",
    });
  });

  it("keeps OpenAI models (bare or qualified) on OpenAI's Responses API", async () => {
    const request = await sendOnce("openai:gpt-4o");
    expect(request.url).toBe(`${OPENAI_DEFAULT_BASE_URL}/responses`);
    expect(request.headers.get("authorization")).toBe("Bearer sk-openai");
    expect(JSON.parse(request.body)).toMatchObject({ model: "gpt-4o" });
  });
});

const USAGE = {
  inputTokens: {
    total: 1000,
    noCache: 1000,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 200, text: 200, reasoning: undefined },
};

function answeringModel(text: string) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "text-start", id: "t" });
          controller.enqueue({ type: "text-delta", id: "t", delta: text });
          controller.enqueue({ type: "text-end", id: "t" });
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "stop", raw: undefined },
            usage: USAGE,
          });
          controller.close();
        },
      }),
    }),
  });
}

async function runTurn(
  resolveModel: Parameters<typeof createVercelModelGateway>[0],
  extra: Partial<StreamGenerationInput> = {},
) {
  const onFinish = vi.fn<NonNullable<StreamGenerationInput["onFinish"]>>(
    async () => undefined,
  );
  const output = await createVercelModelGateway(resolveModel).streamText({
    workspaceId: "org_model_providers_test",
    agentId: "agent_1",
    model: HAIKU,
    temperature: 0.2,
    maxTokens: 100,
    systemInstructions: "Be brief.",
    messages: [{ role: "user", content: "وش الدوام؟" }],
    onFinish,
    ...extra,
  });
  let text = "";
  for await (const chunk of output.textStream) text += chunk;
  return { text, metrics: await output.getMetrics(), onFinish };
}

describe("gateway with another provider's model (fake provider)", () => {
  it("streams a Claude reply and meters it at Claude's price", async () => {
    const { text, metrics, onFinish } = await runTurn((name) => {
      if (name !== HAIKU) throw new Error(`unexpected model ${name}`);
      return answeringModel("الدوام من ٩ الصبح");
    });
    expect(text).toBe("الدوام من ٩ الصبح");
    expect(onFinish.mock.calls[0]?.[0].model).toBe(HAIKU);
    // 1000 * $0.10 + 200 * $0.50 per 1M tokens.
    expect(metrics.estimatedCostUsd).toBeCloseTo(0.0002, 7);
  });

  it("falls back to the platform model when the Claude call fails", async () => {
    const spy = capture();
    const { text, onFinish } = await runTurn(
      (name) =>
        name === HAIKU
          ? resolveLanguageModel(name, allProviders, { fetch: spy.fetch })
          : answeringModel("Fallback"),
      { fallbackModel: "gpt-4o-mini" },
    );
    expect(spy.requests[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(text).toBe("Fallback");
    expect(onFinish.mock.calls[0]?.[0].model).toBe("gpt-4o-mini");
  });
});

describe("Arabic golden-set gate", () => {
  const passing: GoldenSetRun = {
    datasetVersion: ARABIC_GOLDEN_SET_VERSION,
    generationMode: "live-anthropic",
    ranAt: "2026-12-01T00:00:00.000Z",
    grounding: GOLDEN_PASS_THRESHOLDS.grounding,
    refusal: GOLDEN_PASS_THRESHOLDS.refusal,
    languageMatch: GOLDEN_PASS_THRESHOLDS.languageMatch,
  };

  it("tracks the checked-in dialect set's version", () => {
    expect(loadArabicDialectSet().dataset.version).toBe(
      ARABIC_GOLDEN_SET_VERSION,
    );
  });

  it("passes a live run of that model's provider at the thresholds", () => {
    expect(passesGoldenSet(HAIKU, passing)).toBe(true);
  });

  it("refuses a missing, offline, other-provider, stale or low run", () => {
    expect(passesGoldenSet(HAIKU, undefined)).toBe(false);
    expect(
      passesGoldenSet(HAIKU, { ...passing, generationMode: "deterministic" }),
    ).toBe(false);
    expect(
      passesGoldenSet(HAIKU, { ...passing, generationMode: "live-openai" }),
    ).toBe(false);
    expect(
      passesGoldenSet(HAIKU, { ...passing, datasetVersion: "ar-dialects-v0" }),
    ).toBe(false);
    expect(
      passesGoldenSet(HAIKU, {
        ...passing,
        grounding: passing.grounding - 0.01,
      }),
    ).toBe(false);
    expect(passesGoldenSet(HAIKU, { ...passing, languageMatch: 0.5 })).toBe(
      false,
    );
  });

  it("labels a run with the provider that answered", () => {
    expect(goldenRunGenerationMode(HAIKU, true)).toBe("live-anthropic");
    expect(goldenRunGenerationMode("gpt-4o-mini", true)).toBe("live-openai");
    // The offline gateway answers whatever model is named: never a pass.
    expect(goldenRunGenerationMode(HAIKU, false)).toBe("deterministic");
  });

  it("names why a run does not pass", () => {
    expect(goldenSetFailures(HAIKU, passing)).toEqual([]);
    expect(
      goldenSetFailures(HAIKU, {
        ...passing,
        generationMode: "deterministic",
        refusal: 0.5,
      }),
    ).toEqual([
      "generation mode deterministic, not live-anthropic",
      `refusal 0.5 < ${GOLDEN_PASS_THRESHOLDS.refusal}`,
    ]);
  });

  it("records a run from the benchmark report", () => {
    const { dataset, chunks } = loadArabicDialectSet();
    const report = scoreArabicDialectRun({
      system: HAIKU,
      generationMode: "live-anthropic",
      dataset,
      chunks,
      responses: dataset.cases.map((c) => ({ caseId: c.id, answer: "" })),
      timestamp: "2026-12-01T00:00:00.000Z",
    });
    expect(goldenRunFromReport(report)).toEqual({
      datasetVersion: ARABIC_GOLDEN_SET_VERSION,
      generationMode: "live-anthropic",
      ranAt: "2026-12-01T00:00:00.000Z",
      grounding: report.overall.grounding,
      refusal: report.overall.refusal,
      languageMatch: report.overall.languageMatch,
    });
  });
});
