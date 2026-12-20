import { describe, expect, it } from "vitest";

import {
  RERANK_CANDIDATE_POOL,
  createEmbeddingReranker,
  createLlmReranker,
  parseRankedIndices,
  rerankCandidateCount,
  resolveRerankerMode,
} from "./rerankers";

import type { IEmbeddingProvider, RerankInput } from "../core/contracts";

const input: RerankInput = {
  workspaceId: "org_rerank_unit",
  query: "وش مواقف السيارات؟",
  candidates: [
    { chunkId: "a", content: "Opening hours", initialScore: 0.9 },
    { chunkId: "b", content: "Valet parking at the gate", initialScore: 0.7 },
    { chunkId: "c", content: "Family section", initialScore: 0.5 },
  ],
  topN: 2,
  minScoreThreshold: 0,
};

describe("resolveRerankerMode (#605)", () => {
  it("is off by default and for unknown values", () => {
    expect(resolveRerankerMode({})).toBe("off");
    expect(resolveRerankerMode({ RETRIEVAL_RERANKER: "cohere" })).toBe("off");
  });

  it("reads llm and embedding, trimmed and case-insensitive", () => {
    expect(resolveRerankerMode({ RETRIEVAL_RERANKER: " LLM " })).toBe("llm");
    expect(resolveRerankerMode({ RETRIEVAL_RERANKER: "embedding" })).toBe(
      "embedding",
    );
  });

  it("widens the candidate pool only when a reranker is on", () => {
    expect(rerankCandidateCount("off", 5)).toBe(5);
    expect(rerankCandidateCount("llm", 5)).toBe(RERANK_CANDIDATE_POOL);
    expect(rerankCandidateCount("embedding", 40)).toBe(40);
  });
});

describe("parseRankedIndices", () => {
  it("keeps valid, unique 1-based indices in order", () => {
    expect(parseRankedIndices("[2, 2, 9, 1]", 3)).toEqual([1, 0]);
    expect(parseRankedIndices("Ranking: [3,1]", 3)).toEqual([2, 0]);
  });

  it("throws on output without a ranking", () => {
    expect(() => parseRankedIndices("no idea", 3)).toThrow("no ranking");
  });
});

describe("createLlmReranker (fake model)", () => {
  it("orders by the model's ranking, then the rest by vector score", async () => {
    const usage: number[] = [];
    const reranker = createLlmReranker({
      model: "fake-model",
      generate: async ({ prompt }) => {
        expect(prompt).toContain("Valet parking");
        return { text: "[2]", promptTokens: 100, completionTokens: 5 };
      },
      onUsage: (u) => usage.push(u.promptTokens + u.completionTokens),
    });
    const results = await reranker.rerank(input);
    expect(results.map((r) => r.chunkId)).toEqual(["b", "a"]);
    expect(results[0]!.relevanceScore).toBeGreaterThan(
      results[1]!.relevanceScore,
    );
    expect(usage).toEqual([105]);
  });

  it("rejects unparseable output so the caller falls back", async () => {
    const reranker = createLlmReranker({
      model: "fake-model",
      generate: async () => ({
        text: "sorry",
        promptTokens: 1,
        completionTokens: 1,
      }),
    });
    await expect(reranker.rerank(input)).rejects.toThrow("no ranking");
  });
});

describe("createEmbeddingReranker (fake embedder)", () => {
  it("orders candidates by cosine similarity to the query", async () => {
    const vectors: Record<string, number[]> = {
      [input.query]: [1, 0],
      "Opening hours": [0, 1],
      "Valet parking at the gate": [0.9, 0.1],
      "Family section": [0.5, 0.5],
    };
    const embedder: IEmbeddingProvider = {
      getDimensions: () => 2,
      generateEmbeddings: async ({ texts }) => ({
        model: "fake-embed",
        totalTokens: texts.length,
        embeddings: texts.map((t) => ({
          embedding: vectors[t] ?? [0, 0],
          tokenCount: 1,
        })),
      }),
    };
    const tokens: number[] = [];
    const reranker = createEmbeddingReranker({
      embedder,
      model: "fake-embed",
      onUsage: (u) => tokens.push(u.tokens),
    });
    const results = await reranker.rerank(input);
    expect(results.map((r) => r.chunkId)).toEqual(["b", "c"]);
    expect(tokens).toEqual([4]);
  });
});
