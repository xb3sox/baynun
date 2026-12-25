import { generateText, streamText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeEnv } from "@workspace/shared/constants";

import {
  configuredEmbeddingOrigin,
  expectedSourceEmbeddingModel,
  isAiOffline,
  isSourceEmbeddingCompatible,
  OFFLINE_EMBEDDING_MODEL,
  OPENAI_DEFAULT_BASE_URL,
  resolveAiConfig,
  resolveChatModel,
  resolveEmbeddingModel,
  resolveLanguageModel,
  resolveSourceEmbeddingModel,
  validateAiConfig,
} from "../modules/ai/provider";
import {
  calculateEmbeddingCostUsd,
  calculateModelCostUsd,
  createDeterministicModelGateway,
  isMeteredEmbedding,
  isPricedModel,
} from "../modules/chat/model-gateway";
import { EmbeddingProviderError } from "../modules/core/contracts";
import { createOpenAIEmbeddingProvider } from "../modules/knowledge/embeddings";

import type { AiConfig } from "../modules/ai/provider";

const WORKSPACE_ID = "org_ai_provider_test";

/** Records each provider request; answers 500 so no real call is needed. */
function capture() {
  const urls: string[] = [];
  const headers: string[] = [];
  const bodies: unknown[] = [];
  const fetchSpy = vi.fn<typeof fetch>((input, init) => {
    urls.push(String(input instanceof Request ? input.url : input));
    headers.push(new Headers(init?.headers).get("authorization") ?? "");
    if (typeof init?.body === "string") bodies.push(JSON.parse(init.body));
    return Promise.resolve(new Response("{}", { status: 500 }));
  });
  return { urls, headers, bodies, fetch: fetchSpy };
}

/** Imports a module graph fresh against the given env values. */
async function loadWithEnv<T>(
  path: string,
  values: Record<string, unknown>,
): Promise<T> {
  vi.resetModules();
  vi.doMock("../env", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../env")>();
    return {
      env: {
        ...actual.env,
        // Only the values under test decide the provider.
        OPENAI_API_KEY: undefined,
        AI_BASE_URL: undefined,
        AI_CHAT_PROVIDER: undefined,
        AI_CHAT_MODEL: undefined,
        AI_UTILITY_MODEL: undefined,
        AI_EMBEDDING_PROVIDER: undefined,
        AI_EMBEDDING_MODEL: undefined,
        AI_EMBEDDING_DIMENSIONS: undefined,
        AI_MODEL_PRICES: undefined,
        TRUSTED_PROXY_PROVIDER: "none",
        ...values,
      },
    };
  });
  return (await import(path)) as T;
}

describe("isAiOffline (#708)", () => {
  it("is true only when chat and embeddings are both offline", () => {
    expect(
      isAiOffline(
        resolveAiConfig({
          NODE_ENV: NodeEnv.PRODUCTION,
          AI_CHAT_PROVIDER: "offline",
          AI_EMBEDDING_PROVIDER: "offline",
        }),
      ),
    ).toBe(true);
    expect(
      isAiOffline(resolveAiConfig({ NODE_ENV: NodeEnv.DEVELOPMENT })),
    ).toBe(true);
    expect(
      isAiOffline(
        resolveAiConfig({ NODE_ENV: NodeEnv.TEST, OPENAI_API_KEY: "sk-test" }),
      ),
    ).toBe(false);
    expect(
      isAiOffline(
        resolveAiConfig({
          NODE_ENV: NodeEnv.TEST,
          OPENAI_API_KEY: "sk-test",
          AI_EMBEDDING_PROVIDER: "offline",
        }),
      ),
    ).toBe(false);
    expect(isAiOffline(resolveAiConfig({ NODE_ENV: NodeEnv.PRODUCTION }))).toBe(
      false,
    );
  });
});

describe("resolveAiConfig", () => {
  it("defaults to OpenAI names and the offline path without a key outside production", () => {
    const config = resolveAiConfig({ NODE_ENV: NodeEnv.DEVELOPMENT });
    expect(config).toMatchObject({
      baseURL: OPENAI_DEFAULT_BASE_URL,
      compatibleEndpoint: false,
      chatProvider: "offline",
      chatModel: "gpt-4o-mini",
      utilityModel: "gpt-4o-mini",
      embeddingProvider: "offline",
      embeddingModel: "text-embedding-3-small",
      embeddingDimensions: 1536,
    });
    expect(validateAiConfig(config)).toEqual([]);
  });

  it("goes live for both with a key, and never falls back silently in production", () => {
    expect(
      resolveAiConfig({ NODE_ENV: NodeEnv.TEST, OPENAI_API_KEY: "sk-test" }),
    ).toMatchObject({ chatProvider: "openai", embeddingProvider: "openai" });
    expect(resolveAiConfig({ NODE_ENV: NodeEnv.PRODUCTION })).toMatchObject({
      chatProvider: "unconfigured",
      embeddingProvider: "unconfigured",
    });
  });

  it("honours explicit providers, a compatible base URL and separate models", () => {
    const config = resolveAiConfig({
      NODE_ENV: NodeEnv.PRODUCTION,
      OPENAI_API_KEY: "ollama",
      AI_BASE_URL: "http://localhost:11434/v1/",
      AI_CHAT_MODEL: "qwen3:4b",
      AI_UTILITY_MODEL: "qwen2.5:3b",
      AI_EMBEDDING_PROVIDER: "offline",
      AI_EMBEDDING_DIMENSIONS: "1536",
    });
    expect(config).toMatchObject({
      baseURL: "http://localhost:11434/v1",
      compatibleEndpoint: true,
      chatProvider: "openai",
      chatModel: "qwen3:4b",
      utilityModel: "qwen2.5:3b",
      embeddingProvider: "offline",
      embeddingDimensions: 1536,
    });
    expect(validateAiConfig(config)).toEqual([]);
    // Explicit offline in production is allowed: the operator declared it.
    expect(
      resolveAiConfig({
        NODE_ENV: NodeEnv.PRODUCTION,
        AI_CHAT_PROVIDER: "offline",
      }).chatProvider,
    ).toBe("offline");
  });

  it("rejects a stored-dimension mismatch and a live provider without a key", () => {
    const mismatch = validateAiConfig(
      resolveAiConfig({
        OPENAI_API_KEY: "k",
        AI_EMBEDDING_MODEL: "qwen3-embedding:0.6b",
        AI_EMBEDDING_DIMENSIONS: 1024,
      }),
    );
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0]).toMatch(/AI_EMBEDDING_DIMENSIONS=1024.*vector\(1536\)/);

    expect(
      validateAiConfig(
        resolveAiConfig({
          AI_CHAT_PROVIDER: "openai",
          AI_EMBEDDING_PROVIDER: "openai",
        }),
      ),
    ).toEqual([
      expect.stringMatching(/AI_CHAT_PROVIDER=openai needs OPENAI_API_KEY/),
      expect.stringMatching(
        /AI_EMBEDDING_PROVIDER=openai needs OPENAI_API_KEY/,
      ),
    ]);
  });

  it("keeps migrated OpenAI embedding models only on api.openai.com", () => {
    const openai = resolveAiConfig({ OPENAI_API_KEY: "k" });
    const local = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_BASE_URL: "http://localhost:11434/v1",
      AI_EMBEDDING_MODEL: "local-1536",
    });
    expect(resolveSourceEmbeddingModel("text-embedding-3-large", openai)).toBe(
      "text-embedding-3-large",
    );
    expect(resolveSourceEmbeddingModel("text-embedding-3-small", local)).toBe(
      "local-1536",
    );
    expect(resolveSourceEmbeddingModel("text-embedding-3-large", local)).toBe(
      "local-1536",
    );
    expect(resolveSourceEmbeddingModel(null, openai)).toBe(
      "text-embedding-3-small",
    );
  });
});

/** A source's stored provenance, as ingestion under `config` writes it. */
const storedUnder = (model: string, config: AiConfig) => ({
  embeddingModel: model,
  ...configuredEmbeddingOrigin(config),
});

describe("embedding provenance (issue #199)", () => {
  const offline = resolveAiConfig({});
  const openai = resolveAiConfig({ OPENAI_API_KEY: "k" });
  const local = resolveAiConfig({
    OPENAI_API_KEY: "k",
    AI_BASE_URL: "http://localhost:11434/v1",
    AI_EMBEDDING_MODEL: "local-1536",
  });

  it("only queries vectors from the configured embedding space", () => {
    expect(isSourceEmbeddingCompatible(OFFLINE_EMBEDDING_MODEL, offline)).toBe(
      true,
    );
    expect(isSourceEmbeddingCompatible("text-embedding-3-small", offline)).toBe(
      false,
    );
    expect(isSourceEmbeddingCompatible(OFFLINE_EMBEDDING_MODEL, openai)).toBe(
      false,
    );
    expect(isSourceEmbeddingCompatible("text-embedding-3-small", openai)).toBe(
      true,
    );
    expect(isSourceEmbeddingCompatible("text-embedding-3-large", openai)).toBe(
      true,
    );
    expect(isSourceEmbeddingCompatible("local-1536", local)).toBe(true);
    expect(isSourceEmbeddingCompatible("text-embedding-3-small", local)).toBe(
      false,
    );
    expect(isSourceEmbeddingCompatible(null, openai)).toBe(false);
    expect(
      expectedSourceEmbeddingModel("text-embedding-3-large", offline),
    ).toBe(OFFLINE_EMBEDDING_MODEL);
  });

  it("retrieval refuses sources embedded in another space", async () => {
    const { assertSourcesQueryable, resolveQueryEmbeddingModel } =
      await import("../modules/retrieval/retrieval-service");
    const queryUnder = (latest: string | undefined, config: AiConfig) => ({
      embeddingModel: resolveQueryEmbeddingModel(latest, config),
      ...configuredEmbeddingOrigin(config),
    });
    expect(() =>
      assertSourcesQueryable(
        [storedUnder(OFFLINE_EMBEDDING_MODEL, offline)],
        queryUnder(OFFLINE_EMBEDDING_MODEL, offline),
      ),
    ).not.toThrow();
    expect(() =>
      assertSourcesQueryable([], queryUnder(undefined, openai)),
    ).not.toThrow();
    expect(() =>
      assertSourcesQueryable(
        [
          storedUnder("text-embedding-3-small", openai),
          storedUnder(OFFLINE_EMBEDDING_MODEL, offline),
        ],
        queryUnder("text-embedding-3-small", openai),
      ),
    ).toThrow(
      expect.objectContaining({
        status: 409,
        code: "knowledge.embedding_provenance_mismatch",
      }),
    );
    expect(() =>
      assertSourcesQueryable(
        [storedUnder("text-embedding-3-small", openai)],
        queryUnder("text-embedding-3-small", offline),
      ),
    ).toThrow(expect.objectContaining({ status: 409 }));
  });

  it("retrieval refuses sources from two live embedding spaces", async () => {
    const { assertSourcesQueryable, resolveQueryEmbeddingModel } =
      await import("../modules/retrieval/retrieval-service");
    // Each model is served by api.openai.com on its own, but the query is
    // embedded with only one of them.
    const sources = [
      storedUnder("text-embedding-3-large", openai),
      storedUnder("text-embedding-3-small", openai),
    ];
    const query = {
      embeddingModel: resolveQueryEmbeddingModel(
        "text-embedding-3-large",
        openai,
      ),
      ...configuredEmbeddingOrigin(openai),
    };
    expect(query.embeddingModel).toBe("text-embedding-3-large");
    expect(() => assertSourcesQueryable(sources, query)).toThrow(
      expect.objectContaining({
        status: 409,
        code: "knowledge.embedding_provenance_mismatch",
      }),
    );
    expect(() =>
      assertSourcesQueryable(
        [
          storedUnder("text-embedding-3-large", openai),
          storedUnder("text-embedding-3-large", openai),
        ],
        query,
      ),
    ).not.toThrow();
  });
});

describe("resolveChatModel", () => {
  it("keeps a stored OpenAI model on OpenAI until a platform model is pinned", () => {
    const openai = resolveAiConfig({ OPENAI_API_KEY: "k" });
    expect(resolveChatModel("gpt-4o", openai)).toBe("gpt-4o");
    expect(resolveChatModel(undefined, openai)).toBe("gpt-4o-mini");
    const pinned = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_CHAT_MODEL: "gpt-4.1-nano",
    });
    expect(resolveChatModel("gpt-4o", pinned)).toBe("gpt-4.1-nano");
    // A stored OpenAI name means nothing to another endpoint.
    const local = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_BASE_URL: "http://localhost:11434/v1",
    });
    expect(resolveChatModel("gpt-4o-mini", local)).toBe("gpt-4o-mini");
    const localPinned = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_BASE_URL: "http://localhost:11434/v1",
      AI_CHAT_MODEL: "qwen3:4b",
    });
    expect(resolveChatModel("gpt-4o", localPinned)).toBe("qwen3:4b");
  });
});

describe("provider factory requests", () => {
  it("sends chat to Chat Completions at a compatible base URL with the key", async () => {
    const spy = capture();
    const config = resolveAiConfig({
      OPENAI_API_KEY: "local-key",
      AI_BASE_URL: "http://localhost:11434/v1",
    });
    await expect(
      generateText({
        model: resolveLanguageModel("qwen3:4b", config, { fetch: spy.fetch }),
        prompt: "hi",
        maxRetries: 0,
      }),
    ).rejects.toBeInstanceOf(Error);
    expect(spy.urls).toEqual(["http://localhost:11434/v1/chat/completions"]);
    expect(spy.headers).toEqual(["Bearer local-key"]);
  });

  it("keeps the Responses API on OpenAI itself", async () => {
    const spy = capture();
    const config = resolveAiConfig({ OPENAI_API_KEY: "sk-test" });
    await expect(
      generateText({
        model: resolveLanguageModel("gpt-4o-mini", config, {
          fetch: spy.fetch,
        }),
        prompt: "hi",
        maxRetries: 0,
      }),
    ).rejects.toBeInstanceOf(Error);
    expect(spy.urls).toEqual([`${OPENAI_DEFAULT_BASE_URL}/responses`]);
  });

  it.each([
    ["gpt-6-luna", { reasoning: { effort: "none" } }],
    ["anthropic:claude-haiku-5-5", { thinking: { type: "disabled" } }],
    [
      "google:gemini-3.5-flash-lite",
      { generationConfig: { thinkingConfig: { thinkingLevel: "minimal" } } },
    ],
  ])(
    "turns thinking off for %s, streamed or not (#136)",
    async (model, expected) => {
      const spy = capture();
      const config = resolveAiConfig({
        OPENAI_API_KEY: "k",
        ANTHROPIC_API_KEY: "k",
        GOOGLE_GENERATIVE_AI_API_KEY: "k",
      });
      const input = {
        model: resolveLanguageModel(model, config, { fetch: spy.fetch }),
        prompt: "hi",
        temperature: 0.2,
        maxOutputTokens: 300,
        maxRetries: 0,
      };
      await expect(generateText(input)).rejects.toBeInstanceOf(Error);
      await streamText({ ...input, onError: () => undefined }).consumeStream();
      expect(spy.bodies).toHaveLength(2);
      for (const body of spy.bodies) expect(body).toMatchObject(expected);
      // Claude Haiku 5.5's guide: send no sampling parameters.
      if (model.startsWith("anthropic:")) {
        for (const body of spy.bodies) {
          expect(body).not.toHaveProperty("temperature");
        }
      }
    },
  );

  it("says nothing about thinking to a model that has none", async () => {
    const spy = capture();
    await expect(
      generateText({
        model: resolveLanguageModel(
          "gpt-4o-mini",
          resolveAiConfig({ OPENAI_API_KEY: "k" }),
          { fetch: spy.fetch },
        ),
        prompt: "hi",
        temperature: 0.2,
        maxRetries: 0,
      }),
    ).rejects.toBeInstanceOf(Error);
    expect(spy.bodies).toHaveLength(1);
    expect(spy.bodies[0]).not.toHaveProperty("reasoning");
    expect(spy.bodies[0]).toMatchObject({ temperature: 0.2 });
  });

  it("sends embeddings to the configured base URL", async () => {
    const spy = capture();
    const config = resolveAiConfig({
      OPENAI_API_KEY: "k",
      AI_BASE_URL: "https://gateway.example/v1",
    });
    const model = resolveEmbeddingModel("local-1536", config, {
      fetch: spy.fetch,
    });
    if (typeof model === "string") throw new Error("expected a model object");
    await expect(
      model.doEmbed({ values: ["hello"], abortSignal: undefined }),
    ).rejects.toBeInstanceOf(Error);
    expect(spy.urls).toEqual(["https://gateway.example/v1/embeddings"]);
  });
});

describe("embedding dimension safety", () => {
  it("never stores a wrong-sized vector and sends `dimensions` only to text-embedding-3", async () => {
    const calls: Array<{ providerOptions?: unknown }> = [];
    const provider = createOpenAIEmbeddingProvider("local-model", 1536, {
      embedManyFn: (options) => {
        calls.push({ providerOptions: options.providerOptions });
        return Promise.resolve({ embeddings: [[0.1, 0.2, 0.3]] });
      },
    });
    await expect(
      provider.generateEmbeddings({
        workspaceId: WORKSPACE_ID,
        texts: ["hello"],
      }),
    ).rejects.toThrow(EmbeddingProviderError);
    expect(calls).toEqual([{ providerOptions: undefined }]);
  });
});

describe("unknown-model metering", () => {
  it("records unknown models at cost 0 instead of guessing a price", () => {
    expect(isPricedModel("qwen3:4b-instruct-2507-q4_K_M")).toBe(false);
    expect(
      calculateModelCostUsd("qwen3:4b-instruct-2507-q4_K_M", 1000, 500),
    ).toBe(0);
    expect(isPricedModel("constructor")).toBe(false);
    expect(calculateModelCostUsd("constructor", 10, 10)).toBe(0);
    expect(calculateEmbeddingCostUsd("toString", 10)).toBe(0);
    expect(isPricedModel("gpt-4o-mini")).toBe(true);
    expect(calculateModelCostUsd("gpt-4o-mini", 1000, 500)).toBe(0.00045);
    // Embeddings: live usage is always recorded, unknown models at cost 0.
    expect(calculateEmbeddingCostUsd("qwen3-embedding:0.6b", 1000)).toBe(0);
    expect(isMeteredEmbedding("qwen3-embedding:0.6b", 1000)).toBe(true);
    expect(isMeteredEmbedding("deterministic-test-1536", 1000)).toBe(false);
    expect(isMeteredEmbedding("deterministic-gateway-model", 1000)).toBe(true);
    expect(calculateEmbeddingCostUsd("text-embedding-3-small", 1_000_000)).toBe(
      0.02,
    );
  });
});

describe("operator model prices (issue #228)", () => {
  afterEach(() => {
    vi.doUnmock("../env");
    vi.resetModules();
  });

  it("meters a model with the operator's price, which wins over the table", async () => {
    const gateway = await loadWithEnv<
      typeof import("../modules/chat/model-gateway")
    >("../modules/chat/model-gateway", {
      NODE_ENV: NodeEnv.DEVELOPMENT,
      OPENAI_API_KEY: "k",
      AI_CHAT_MODEL: "qwen3:8b",
      AI_MODEL_PRICES: "qwen3:8b=1/2, gpt-4o-mini=0.5/0.5",
    });
    expect(gateway.isPricedModel("qwen3:8b")).toBe(true);
    expect(gateway.calculateModelCostUsd("qwen3:8b", 1_000_000, 500_000)).toBe(
      2,
    );
    expect(
      gateway.calculateModelCostUsd("gpt-4o-mini", 1_000_000, 1_000_000),
    ).toBe(1);
  });

  it("a tiny positive price never records a paid turn at 0 (rounded up to 0.000001)", async () => {
    const gateway = await loadWithEnv<
      typeof import("../modules/chat/model-gateway")
    >("../modules/chat/model-gateway", {
      NODE_ENV: NodeEnv.DEVELOPMENT,
      OPENAI_API_KEY: "k",
      AI_MODEL_PRICES: "gpt-4o-mini=0.001/0.001",
    });
    expect(gateway.calculateModelCostUsd("gpt-4o-mini", 100, 50)).toBe(
      0.000001,
    );
    expect(gateway.calculateModelCostUsd("gpt-4o-mini", 0, 0)).toBe(0);
    // The smallest price the parser accepts still records a unit.
    const tiny = await loadWithEnv<
      typeof import("../modules/chat/model-gateway")
    >("../modules/chat/model-gateway", {
      NODE_ENV: NodeEnv.DEVELOPMENT,
      OPENAI_API_KEY: "k",
      AI_MODEL_PRICES: "gpt-4o-mini=0.000001/0.000001",
    });
    expect(tiny.calculateModelCostUsd("gpt-4o-mini", 100, 50)).toBe(0.000001);
    // A denormal price underflows the product to 0: still one unit.
    const denormal = await loadWithEnv<
      typeof import("../modules/chat/model-gateway")
    >("../modules/chat/model-gateway", {
      NODE_ENV: NodeEnv.DEVELOPMENT,
      OPENAI_API_KEY: "k",
      AI_MODEL_PRICES: `gpt-4o-mini=0.${"0".repeat(322)}5/0`,
    });
    expect(denormal.calculateModelCostUsd("gpt-4o-mini", 100, 50)).toBe(
      0.000001,
    );
    // Output-only tokens at an output price of 0 are free.
    expect(denormal.calculateModelCostUsd("gpt-4o-mini", 0, 50)).toBe(0);
    // Exact amounts are not pushed up by float noise.
    expect(gateway.roundUpToMicroUsd(0.02)).toBe(0.02);
    expect(gateway.roundUpToMicroUsd(0.00045)).toBe(0.00045);
    expect(gateway.roundUpToMicroUsd(0.0000011)).toBe(0.000002);
    expect(gateway.roundUpToMicroUsd(1.5e-10)).toBe(0.000001);
    expect(gateway.roundUpToMicroUsd(0)).toBe(0);
  });

  it("rejects malformed prices at startup", () => {
    expect(
      validateAiConfig(resolveAiConfig({ AI_MODEL_PRICES: "qwen3:8b=1" })),
    ).toEqual([expect.stringContaining("AI_MODEL_PRICES")]);
  });

  it("production never answers with an unpriced stored model", () => {
    const production = resolveAiConfig({
      NODE_ENV: NodeEnv.PRODUCTION,
      OPENAI_API_KEY: "k",
    });
    expect(resolveChatModel("gpt-4o", production)).toBe("gpt-4o");
    expect(resolveChatModel("unpriced-model", production)).toBe("gpt-4o-mini");
    const priced = resolveAiConfig({
      NODE_ENV: NodeEnv.PRODUCTION,
      OPENAI_API_KEY: "k",
      AI_MODEL_PRICES: "unpriced-model=1/1",
    });
    expect(resolveChatModel("unpriced-model", priced)).toBe("unpriced-model");
    // Development keeps it (metered at cost 0, with a warning).
    const dev = resolveAiConfig({ OPENAI_API_KEY: "k" });
    expect(resolveChatModel("unpriced-model", dev)).toBe("unpriced-model");
  });
});

describe("startup and production behaviour", () => {
  afterEach(() => {
    vi.doUnmock("../env");
    vi.resetModules();
  });

  it("refuses to start with an embedding model of another dimension", async () => {
    await expect(
      loadWithEnv("../modules/ai/provider", {
        NODE_ENV: NodeEnv.PRODUCTION,
        OPENAI_API_KEY: "k",
        AI_EMBEDDING_MODEL: "qwen3-embedding:0.6b",
        AI_EMBEDDING_DIMENSIONS: 1024,
      }),
    ).rejects.toThrow(/Invalid AI provider configuration[\s\S]*vector\(1536\)/);
  });

  it("answers a translated 503 instead of a canned reply in production without a provider", async () => {
    const gateway = await loadWithEnv<
      typeof import("../modules/chat/model-gateway")
    >("../modules/chat/model-gateway", { NODE_ENV: NodeEnv.PRODUCTION });
    let thrown: unknown;
    try {
      gateway.createDefaultModelGateway();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      status: 503,
      code: "common:error.assistantNotConfigured",
    });

    const embeddings = await import("../modules/knowledge/embeddings");
    await expect(
      embeddings.createDefaultEmbeddingProvider().generateEmbeddings({
        workspaceId: WORKSPACE_ID,
        texts: ["hello"],
      }),
    ).rejects.toThrow(/No embedding provider is configured/);
  });

  it("refuses AI turns without storing them, but still lets handoff messages reach staff", async () => {
    const service = await loadWithEnv<typeof import("../modules/chat/service")>(
      "../modules/chat/service",
      { NODE_ENV: NodeEnv.PRODUCTION },
    );
    const { db } = await import("@workspace/db/server");
    const { and, eq } = await import("@workspace/db");
    const { agent, conversation, message, organization } =
      await import("@workspace/db/schema");
    const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
    const orgId = `org_ainc_${run}`;
    const agentId = `agt_ainc_${run}`;
    await db.insert(organization).values({
      id: orgId,
      name: `AI not configured ${run}`,
      slug: `ai-nc-${run}`,
      createdAt: new Date(),
    });
    try {
      await db.insert(agent).values({
        id: agentId,
        workspaceId: orgId,
        name: "Unconfigured",
        slug: `unconfigured-${run}`,
        status: "active",
      });
      const [foundAgent] = await db
        .select()
        .from(agent)
        .where(eq(agent.id, agentId));
      if (!foundAgent) throw new Error("agent not seeded");
      const turn = (conversationId?: string) =>
        service.executeGroundedChatTurn({
          foundAgent,
          workspaceId: orgId,
          visitorId: "vis_ainc",
          channel: "playground",
          conversationId,
          messages: [{ role: "user", content: "hello" }],
        });
      const notConfigured = {
        status: 503,
        code: "common:error.assistantNotConfigured",
      };

      // New conversation: nothing is created.
      await expect(turn()).rejects.toMatchObject(notConfigured);
      const created = await db
        .select({ id: conversation.id })
        .from(conversation)
        .where(eq(conversation.agentId, agentId));
      expect(created).toHaveLength(0);

      // Active (AI) conversation: refused before the visitor message is stored.
      const activeId = `conv_ainc_a_${run}`;
      const waitingId = `conv_ainc_w_${run}`;
      await db.insert(conversation).values([
        {
          id: activeId,
          workspaceId: orgId,
          agentId,
          visitorId: "vis_ainc",
          channel: "playground",
          status: "active",
        },
        {
          id: waitingId,
          workspaceId: orgId,
          agentId,
          visitorId: "vis_ainc",
          channel: "playground",
          status: "waiting",
        },
      ]);
      await expect(turn(activeId)).rejects.toMatchObject(notConfigured);

      // Waiting for a teammate: the message is stored for staff, no AI work.
      const res = await turn(waitingId);
      expect(res.status).toBe(200);
      await res.text();
      const stored = await db
        .select({ conversationId: message.conversationId })
        .from(message)
        .where(
          and(eq(message.senderType, "visitor"), eq(message.content, "hello")),
        );
      const mine = stored.map((m) => m.conversationId);
      expect(mine).toContain(waitingId);
      expect(mine).not.toContain(activeId);
    } finally {
      await db.delete(organization).where(eq(organization.id, orgId));
    }
  }, 60_000);

  it("rejects an embedding migration that retrieval would not query with", async () => {
    const migration = await loadWithEnv<
      typeof import("../modules/knowledge/embedding-migration")
    >("../modules/knowledge/embedding-migration", {
      NODE_ENV: NodeEnv.PRODUCTION,
      // Production has no dev fallback for the audit chain key (#48).
      SECRETS_ENCRYPTION_KEY: "test-only-not-a-real-vault-key-0123456789",
      OPENAI_API_KEY: "k",
      AI_BASE_URL: "http://localhost:11434/v1",
      AI_EMBEDDING_MODEL: "local-1536",
    });
    await expect(
      migration.migrateAgentEmbeddings({
        jobId: "job_x",
        workspaceId: WORKSPACE_ID,
        agentId: "agt_x",
        targetModel: "text-embedding-3-large",
        targetDimensions: 1536,
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: "knowledge.unsupported_embedding_model",
    });

    // The configured model is a valid target (no sources: nothing to do).
    const { createDeterministicEmbeddingProvider } =
      await import("../modules/knowledge/embeddings");
    const { db } = await import("@workspace/db/server");
    const { eq } = await import("@workspace/db");
    const { organization } = await import("@workspace/db/schema");
    const orgId = `org_aimig_${Date.now().toString(36)}`;
    await db.insert(organization).values({
      id: orgId,
      name: `AI migration ${orgId}`,
      slug: orgId.replaceAll("_", "-"),
      createdAt: new Date(),
    });
    try {
      await expect(
        migration.migrateAgentEmbeddings(
          {
            jobId: "job_none",
            workspaceId: orgId,
            agentId: "agt_none",
            targetModel: "local-1536",
            targetDimensions: 1536,
          },
          { embedder: createDeterministicEmbeddingProvider() },
        ),
      ).resolves.toMatchObject({
        migratedChunks: 0,
        targetModel: "local-1536",
      });
    } finally {
      await db.delete(organization).where(eq(organization.id, orgId));
    }
  }, 60_000);

  it("never labels offline (lexical) vectors with a live model name", async () => {
    const migration = await loadWithEnv<
      typeof import("../modules/knowledge/embedding-migration")
    >("../modules/knowledge/embedding-migration", {
      NODE_ENV: NodeEnv.DEVELOPMENT,
      AI_EMBEDDING_PROVIDER: "offline",
    });
    await expect(
      migration.migrateAgentEmbeddings({
        jobId: "job_x",
        workspaceId: WORKSPACE_ID,
        agentId: "agt_x",
        targetModel: "text-embedding-3-small",
        targetDimensions: 1536,
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: "knowledge.unsupported_embedding_model",
    });
  });

  it.each([
    [
      "كم يستغرق التوصيل؟",
      "يستغرق التوصيل يومين.",
      "يستغرق التوصيل يومين. [1]",
    ],
    [
      "How long does delivery take?",
      "Two days.",
      "Based on the available sources: Two days. [1]",
    ],
  ])(
    "answers the latest offline question with a citation: %s",
    async (question, source, expected) => {
      const stream = await createDeterministicModelGateway().streamText({
        workspaceId: WORKSPACE_ID,
        agentId: "agt_x",
        model: "gpt-4o-mini",
        temperature: 0.2,
        maxTokens: 100,
        systemInstructions: `<source index="1">\n${source}\n</source>`,
        messages: [
          { role: "user", content: "مرحبا" },
          { role: "assistant", content: "أهلاً" },
          { role: "user", content: question },
        ],
      });
      let text = "";
      for await (const delta of stream.textStream) text += delta;
      expect(text).toBe(expected);
    },
  );

  it("keeps the deterministic gateway in development without a key", async () => {
    const gateway = await loadWithEnv<
      typeof import("../modules/chat/model-gateway")
    >("../modules/chat/model-gateway", { NODE_ENV: NodeEnv.DEVELOPMENT });
    const stream = await gateway.createDefaultModelGateway().streamText({
      workspaceId: WORKSPACE_ID,
      agentId: "agt_x",
      model: "gpt-4o-mini",
      temperature: 0.2,
      maxTokens: 100,
      systemInstructions: "none",
      messages: [{ role: "user", content: "hi" }],
    });
    let text = "";
    for await (const delta of stream.textStream) text += delta;
    expect(text).toBe("I could not verify that from the available sources.");
  });
});
