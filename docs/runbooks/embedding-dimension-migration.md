# Embedding provenance and stored-dimension migration

Issue #199, ADR-012. Stored vectors are only comparable with query vectors from the same embedding space: the same model, from the same provider and endpoint, at the same size.

## What every source records

`data_source` keeps where its vectors came from:

| Column                 | Value                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `embedding_model`      | the model name the provider reported                                                                                      |
| `embedding_dimensions` | the vector size                                                                                                           |
| `embedding_provider`   | `openai` (any OpenAI-compatible API) or `offline` (lexical vectors); null means unknown                                   |
| `embedding_endpoint`   | the API host of `AI_BASE_URL` (for example `api.openai.com`, `localhost:11434`); null offline. Never a key, path or query |

Ingestion writes all four whenever it stores vectors. Vectors are reused (unchanged text, or a duplicate's chunks) and queried only when all four match the configured provider (`configuredEmbeddingOrigin()` in `packages/api/src/modules/ai/provider.ts`). Retrieval otherwise refuses with 409 `knowledge.embedding_provenance_mismatch`, naming what the knowledge was embedded with and what queries use.

### Origins after upgrading to migration 0058

Migration `0060_embedding_origin` backfills what the model name proves: `deterministic-test-1536` is `offline`; OpenAI's model names (`text-embedding-3-small`, `-3-large`, `ada-002`) get `openai` at `api.openai.com`. Any other name (for example an Ollama model) came from an endpoint nobody recorded and stays null, so its agent's knowledge is refused until re-embedded.

To re-embed one agent under the configured provider (also the fix after changing `AI_BASE_URL`): `POST /api/organizations/:id/agents/:agentId/sources/migrate-embeddings` with `{"targetModel": "<AI_EMBEDDING_MODEL>", "targetDimensions": <current size>}`. The worker re-embeds every chunk (spend recorded, spend cap checked per batch) and stamps the new origin. Re-reading a single source does the same for that source.

## Changing the stored vector size

`document_chunk.embedding` is `vector(1536)` (`EMBEDDING_VECTOR_DIMENSIONS` in `packages/db/src/schema/knowledge.ts`). Moving to a model of another size (for example 1,024 dimensions) re-embeds every chunk of every agent, so it is an operator procedure with its own CLI:

```bash
pnpm with-env pnpm -F @workspace/api embeddings:dimension <step>
```

Steps: `status`, `prepare --model <name> --dimensions <n>`, `backfill [--max-usd <usd>] [--batch-size <n>]`, `index`, `swap`, `abort`. Code: `packages/api/src/modules/knowledge/dimension-migration.ts`; test (all steps on copies of the tables): `packages/api/src/test/embedding-dimension-migration.test.ts`.

### Limits

- At most 2,000 dimensions: pgvector's HNSW index takes `vector` columns up to 2,000. `text-embedding-3-large` can be shortened (OpenAI's `dimensions` option, sent for every `text-embedding-3-*` model); other models must return the size natively (every vector is checked).
- Offline, the only model is `deterministic-test-1536` (lexical vectors never carry a live model name).
- The CLI needs the repository with dev dependencies (`tsx`): run it from a checkout of the deployed commit (the old size) on a machine that reaches the database, with the target environment's settings loaded. It is not in the worker image.

### Before you start

1. A fresh backup (`docs/BACKUP_AND_RESTORE.md`). After the swap the old vectors are gone.
2. Disk: the backfill writes a new version of every `document_chunk` row, and the new HNSW index sits next to the old one until the swap. Budget about twice the table and index size.
3. Spend: `SELECT sum(token_count) FROM document_chunk;` times the model's price per token. Every batch is recorded in `ai_cost_event` for the workspace that owns it, and each workspace's spend cap is checked before each of its batches.
4. Load the settings the new release will use for the provider (`OPENAI_API_KEY`, `AI_BASE_URL`, `AI_EMBEDDING_PROVIDER`). Keep `AI_EMBEDDING_DIMENSIONS` at the current size: the running release still checks it at start. The plan records the provider and endpoint, and `backfill` refuses to run under another one.

### Steps

1. **Plan and add the column** (seconds, brief lock):
   `embeddings:dimension prepare --model text-embedding-3-small --dimensions 1024`
   adds a nullable `document_chunk.embedding_next vector(1024)` and records the plan on it. Running it again with the same plan does nothing; another plan is refused until `abort`.
2. **Backfill** (while the platform runs): `embeddings:dimension backfill`. Agent by agent, 100 chunks per batch: spend cap check, embed, record spend, write `embedding_next`. Exit code 2 means not finished: a workspace at its spend cap was skipped (`skippedAgents`) or `--max-usd` was reached. Run it again; it only reads chunks without a new vector.
3. **Index** (while the platform runs): `embeddings:dimension index` builds `document_chunk_embedding_next_hnsw_idx` with `CREATE INDEX CONCURRENTLY` (raise `maintenance_work_mem` for a large table). An interrupted build is dropped and rebuilt on the next run.
4. **Prepare the release**: set `EMBEDDING_VECTOR_DIMENSIONS` to the new size and run `pnpm with-env pnpm -F @workspace/db db:generate`. It generates `ALTER ... SET DATA TYPE vector(<n>)` for `document_chunk` and `embedding_migration_stage` and the new `embedding_dimensions` default. After the swap these are no-ops (no rewrite, the index is kept); on a database that was not swapped they fail inside the migration (`expected <n> dimensions, not 1536`) and nothing changes. Set `AI_EMBEDDING_MODEL` and `AI_EMBEDDING_DIMENSIONS` for the release.
5. **Swap** (maintenance window):
   1. Stop the worker.
   2. `embeddings:dimension backfill` again for chunks saved since step 2.
   3. `embeddings:dimension swap`. In one transaction it locks `document_chunk`, `data_source` and `embedding_migration_stage`; refuses if any chunk lacks a new vector, the index is not valid, or a job is still `processing`; drops `embedding` (and its HNSW index), renames `embedding_next` and its index into place, sets `NOT NULL`, empties and resizes `embedding_migration_stage`, sets the new `embedding_dimensions` default and labels every source with the plan.
   4. Deploy the release right away (migrate, worker, web). Until the new web is up, the old one cannot search knowledge or index text (pgvector refuses the old size), so keep this window short.
6. **After**: `embeddings:dimension status` shows the new `liveDimensions`. Run `VACUUM (ANALYZE) document_chunk;`. The dropped column's space comes back only with a table rewrite (`VACUUM FULL` or pg_repack) in a quiet hour.

### Abort and rollback

- Before the swap: `embeddings:dimension abort` drops `embedding_next` and its index. Spend already recorded stays.
- A queued agent migration that still targets the old size fails after the release (422); queue it again.
- After the swap there is no way back to the old vectors: restore the backup, or run this procedure again toward the old size.
