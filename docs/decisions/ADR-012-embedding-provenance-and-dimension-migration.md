# ADR-012: Embedding Provenance & Stored-Dimension Migration

## Status

Proposed (2026-12-05). Step 1 shipped in #340; steps 2 and 3 are built in the PR for #199 (migration `0060_embedding_origin`, owner review). Operator steps: [`docs/runbooks/embedding-dimension-migration.md`](../runbooks/embedding-dimension-migration.md).

## Context

Vectors are only comparable with query vectors from the same embedding space. `data_source` records `embedding_model` and `embedding_dimensions`; `document_chunk.embedding` is fixed at `vector(1536)`. Switching `AI_EMBEDDING_PROVIDER` (offline ↔ openai), `AI_BASE_URL` or the model can leave vectors queried with another model: grounding gets silently worse. A 1,024- or 3,072-dimension model cannot be used at all.

## Decision

1. **Provenance by model name (done, no schema change).** A ready source is usable only when its `embedding_model` equals `expectedSourceEmbeddingModel()` (`packages/api/src/modules/ai/provider.ts`): `deterministic-test-1536` offline, else the model ingestion would index it with.
   - Ingestion reuses vectors (unchanged content, duplicate content) only on a match.
   - Retrieval refuses to query (409 `knowledge.embedding_provenance_mismatch`) unless every ready source of the agent with chunks carries the one model the query is embedded with. Each source being servable on its own is not enough (for example a 3-large source next to a 3-small one). Re-index or migrate first.
   - A new source inherits the agent's current model (its latest ready source with chunks) instead of the column default, so it is indexed in the same space.
   - Migration in offline mode only accepts `deterministic-test-1536`, so lexical vectors never carry a live model name.
   - Startup keeps refusing an `AI_EMBEDDING_DIMENSIONS` other than the stored column.
2. **Endpoint provenance (migration 0058).** `data_source.embedding_provider` (`offline` | `openai`) and `embedding_endpoint` (the `AI_BASE_URL` host with its port, never a key, path or query; null offline). Backfill: `offline` for `deterministic-test-1536`; `openai` + `api.openai.com` for OpenAI's model names; any other name stays null (unknown origin). Ingestion stamps both whenever it stores vectors, the agent migration stamps them at its swap, and reuse (unchanged or duplicate content) and retrieval require provider, endpoint and model to match the configured provider. An unknown origin never matches: re-embed (agent migration or re-read) first.
3. **Different stored dimension (operator procedure, resumable).** Built as a CLI (`embeddings:dimension`) instead of a "migrating" flag with dual writes, so ingestion and the startup check stay unchanged while it runs:
   1. `prepare`: a nullable `document_chunk.embedding_next vector(N)`; the plan (model, size, provider, endpoint) is recorded as the column's comment so every step agrees. At most 2,000 dimensions (HNSW on `vector`).
   2. `backfill`: re-embeds chunks without a new vector, agent by agent in batches, checking the workspace spend cap before each billable batch and recording each batch in `ai_cost_event` (combined price so far minus what was recorded). Resumable; it is run again right before the swap for chunks saved meanwhile.
   3. `index`: the HNSW index on the new column, `CONCURRENTLY`.
   4. `swap` (worker stopped): in one transaction, refuses unless every chunk has a new vector, the index is valid and no job is processing; drops the old column and its index, renames the new column and index into place, resizes `embedding_migration_stage`, sets the new `embedding_dimensions` default and labels every source with the plan.
   5. The stored size stays one constant shared by schema and app (`EMBEDDING_VECTOR_DIMENSIONS`). The release after the swap sets it; its generated `ALTER ... TYPE vector(N)` is a no-op on the swapped table and fails safely on one that was not swapped. The startup check is unchanged: `AI_EMBEDDING_DIMENSIONS` must equal that constant.

## Consequences

- An agent whose sources came from another provider stops answering from knowledge until re-indexed, instead of answering from wrong neighbours.
- Deployments that embedded with a non-OpenAI model before 0058 have an unknown origin and must re-embed once.
- A size change needs a short maintenance window between the swap and the release start: the old release cannot query or write the new size.
