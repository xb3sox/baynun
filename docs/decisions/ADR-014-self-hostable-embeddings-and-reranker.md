# ADR-014: Self-hostable Embeddings and Reranker

## Status

Proposed (2026-12-08). Needs the owner's approval. Amends the default models in ADR-011.

## Context

ADR-011 sets `text-embedding-3-small` (1,536 dimensions, OpenAI API) as the embedding model. A private or on-premise option (#496) and PDPL questions about where data is processed need a model we can run ourselves. ADR-012 already defines how to switch models and stored dimensions per agent.

## Options (licences read from each model card, 2026-12-08)

| Model                                   | Licence          | Dimensions  | Notes                                                        |
| --------------------------------------- | ---------------- | ----------- | ------------------------------------------------------------ |
| `text-embedding-3-small` (current)      | OpenAI API terms | 1,536       | Hosted only; data leaves our infrastructure.                 |
| **BAAI/bge-m3**                         | MIT              | 1,024       | Multilingual including Arabic; dense and sparse output.      |
| **BAAI/bge-reranker-v2-m3**             | Apache-2.0       | n/a         | Multilingual reranker.                                       |
| Qwen/Qwen3-Embedding (0.6B, 4B, 8B)     | Apache-2.0       | up to 4,096 | Above 2,000 dimensions needs `halfvec` for a pgvector index. |
| intfloat/multilingual-e5-large-instruct | MIT              | 1,024       | Alternative to bge-m3.                                       |
| jinaai/jina-embeddings-v3               | CC-BY-NC-4.0     | n/a         | Rejected: non-commercial.                                    |

## Decision (proposed)

1. Add **bge-m3** behind `IEmbeddingProvider` and **bge-reranker-v2-m3** behind `IReranker`, served from a self-hosted inference container, as the default for private deployments.
2. Keep `text-embedding-3-small` as the SaaS default until the Arabic golden set (`packages/api/src/modules/evaluations/`) shows bge-m3 is at least as good at equal or lower cost; then switch per agent using ADR-012 step 3 (1,024 dimensions).
3. Tests keep the deterministic offline provider; no model downloads in CI.

## Consequences

- A GPU or CPU inference container to run (SaaS optional, on-prem required).
- Retrieval quality must be re-measured on the Arabic golden set before any SaaS switch.

## Required Approval

Owner.
