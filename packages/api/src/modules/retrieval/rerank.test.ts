import { describe, expect, it } from "vitest";

import { RERANK_TIMEOUT_MS, rerankWithFallback } from "./rerank";

import type { IReranker, RerankInput } from "../core/contracts";

const input: RerankInput = {
  workspaceId: "org_rerank_unit",
  query: "opening hours",
  candidates: [
    { chunkId: "a", content: "A", initialScore: 0.4 },
    { chunkId: "b", content: "B", initialScore: 0.9 },
    { chunkId: "c", content: "C", initialScore: 0.7 },
  ],
  topN: 2,
  minScoreThreshold: 0,
};

const byScore = ["b", "c"];

describe("rerankWithFallback (#617)", () => {
  it("uses the reranker's order when it answers in time", async () => {
    const reranker: IReranker = {
      rerank: async () => [
        { chunkId: "c", relevanceScore: 0.95, content: "C" },
        { chunkId: "a", relevanceScore: 0.9, content: "A" },
      ],
    };
    const result = await rerankWithFallback(reranker, input, 50);
    expect(result.status).toBe("reranked");
    expect(result.results.map((r) => r.chunkId)).toEqual(["c", "a"]);
  });

  it("falls back to the vector order when the reranker outlasts its timeout", async () => {
    const reranker: IReranker = {
      rerank: () => new Promise(() => undefined),
    };
    const started = Date.now();
    const result = await rerankWithFallback(reranker, input, 20);
    expect(Date.now() - started).toBeLessThan(500);
    expect(result.status).toBe("timed_out");
    expect(result.results.map((r) => r.chunkId)).toEqual(byScore);
  });

  it("falls back to the vector order when the reranker fails", async () => {
    const reranker: IReranker = {
      rerank: async () => {
        throw new Error("rerank provider down");
      },
    };
    const result = await rerankWithFallback(reranker, input, 50);
    expect(result.status).toBe("errored");
    expect(result.results.map((r) => r.chunkId)).toEqual(byScore);
  });

  it("has a deadline well under a reply's time budget", () => {
    expect(RERANK_TIMEOUT_MS).toBeGreaterThan(0);
    expect(RERANK_TIMEOUT_MS).toBeLessThanOrEqual(1500);
  });
});
