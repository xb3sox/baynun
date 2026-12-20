import { assertWorkspaceId, rerankInputSchema } from "../core/contracts";

import type {
  IEmbeddingProvider,
  IReranker,
  RerankCandidate,
  RerankedResult,
  RerankInput,
} from "../core/contracts";

/**
 * Real rerankers behind `IReranker` (#605). Off unless
 * `RETRIEVAL_RERANKER=llm|embedding`; kept off until a live eval shows
 * dialect grounding +5 points with at most 300 ms p95 added latency.
 */
export const RERANKER_MODES = ["off", "llm", "embedding"] as const;
export type RerankerMode = (typeof RERANKER_MODES)[number];

/** Vector candidates handed to a live reranker, which keeps the top `limit`. */
export const RERANK_CANDIDATE_POOL = 20;

/** Characters of each candidate shown to the LLM reranker. */
const LLM_CANDIDATE_CHARS = 500;
export const LLM_RERANK_MAX_OUTPUT_TOKENS = 60;

/** Cross-lingual re-score model (#605): Arabic queries, English sources. */
export const EMBEDDING_RERANK_MODEL = "text-embedding-3-large";

export const LLM_RERANK_SYSTEM = [
  "You rank knowledge-base passages for a customer-support search.",
  "The question may be Saudi dialect, Arabizi, MSA or English; passages may be Arabic or English.",
  "Return only a JSON array of the passage numbers that help answer the question, most helpful first, at most 5.",
  "When two passages cover the same topic, rank the newer or more specific one first.",
  "Return [] when none helps.",
].join("\n");

export const resolveRerankerMode = (
  source: Readonly<Record<string, string | undefined>> = process.env,
): RerankerMode => {
  const value = source.RETRIEVAL_RERANKER?.trim().toLowerCase();
  return RERANKER_MODES.find((m) => m === value) ?? "off";
};

/** How many vector candidates to fetch: wider only for a live reranker. */
export function rerankCandidateCount(mode: RerankerMode, limit: number) {
  return mode === "off" ? limit : Math.max(limit, RERANK_CANDIDATE_POOL);
}

/** 1-based passage numbers in the model's text → unique 0-based indices. */
export function parseRankedIndices(text: string, count: number): number[] {
  const match = text.match(/\[[\d\s,]*\]/);
  if (!match) throw new Error("Reranker returned no ranking");
  const seen = new Set<number>();
  for (const n of JSON.parse(match[0]) as number[]) {
    if (Number.isInteger(n) && n >= 1 && n <= count) seen.add(n - 1);
  }
  return [...seen];
}

export interface LlmRerankUsage {
  model: string;
  promptTokens: number;
  completionTokens: number;
}

export interface LlmRerankGenerate {
  (request: {
    model: string;
    system: string;
    prompt: string;
    maxOutputTokens: number;
  }): Promise<{ text: string; promptTokens: number; completionTokens: number }>;
}

/** Listwise rerank by a cheap chat model: one call per search. */
export function createLlmReranker(options: {
  model: string;
  generate: LlmRerankGenerate;
  onUsage?: (usage: LlmRerankUsage) => void;
}): IReranker {
  return {
    async rerank(input: RerankInput): Promise<RerankedResult[]> {
      const parsed = parseInput(input);
      if (parsed.candidates.length === 0) return [];
      const prompt = [
        `Question: ${parsed.query}`,
        "",
        ...parsed.candidates.map(
          (c, i) =>
            `[${i + 1}] ${c.content.replace(/\s+/g, " ").slice(0, LLM_CANDIDATE_CHARS)}`,
        ),
      ].join("\n");
      const res = await options.generate({
        model: options.model,
        system: LLM_RERANK_SYSTEM,
        prompt,
        maxOutputTokens: LLM_RERANK_MAX_OUTPUT_TOKENS,
      });
      options.onUsage?.({
        model: options.model,
        promptTokens: res.promptTokens,
        completionTokens: res.completionTokens,
      });
      const ranked = parseRankedIndices(res.text, parsed.candidates.length);
      return orderByRanking(parsed.candidates, ranked, parsed.topN);
    },
  };
}

/** Re-scores candidates by cosine similarity with a stronger embedding model. */
export function createEmbeddingReranker(options: {
  embedder: IEmbeddingProvider;
  model: string;
  onUsage?: (usage: { model: string; tokens: number }) => void;
}): IReranker {
  return {
    async rerank(input: RerankInput): Promise<RerankedResult[]> {
      const parsed = parseInput(input);
      if (parsed.candidates.length === 0) return [];
      const out = await options.embedder.generateEmbeddings({
        workspaceId: parsed.workspaceId,
        model: options.model,
        texts: [parsed.query, ...parsed.candidates.map((c) => c.content)],
      });
      options.onUsage?.({ model: out.model, tokens: out.totalTokens });
      const [query, ...docs] = out.embeddings.map((e) => e.embedding);
      if (!query || docs.length !== parsed.candidates.length) {
        throw new Error("Embedding reranker returned the wrong vector count");
      }
      return parsed.candidates
        .map((c, i) => ({
          chunkId: c.chunkId,
          content: c.content,
          relevanceScore: cosine(query, docs[i] ?? []),
        }))
        .sort((a, b) => b.relevanceScore - a.relevanceScore)
        .slice(0, parsed.topN);
    },
  };
}

function parseInput(input: RerankInput): RerankInput {
  const parsed = rerankInputSchema.parse(input);
  assertWorkspaceId(parsed.workspaceId);
  return parsed;
}

/** The model's picks first, then the rest by vector score. */
function orderByRanking(
  candidates: RerankCandidate[],
  ranked: number[],
  topN: number,
): RerankedResult[] {
  const picked = new Set(ranked);
  const rest = candidates
    .map((_, i) => i)
    .filter((i) => !picked.has(i))
    .sort(
      (a, b) =>
        (candidates[b]?.initialScore ?? 0) - (candidates[a]?.initialScore ?? 0),
    );
  const order = [...ranked, ...rest].slice(0, topN);
  return order.flatMap((index, rank) => {
    const c = candidates[index];
    return c
      ? [
          {
            chunkId: c.chunkId,
            content: c.content,
            relevanceScore: 1 - rank / (order.length + 1),
          },
        ]
      : [];
  });
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}
