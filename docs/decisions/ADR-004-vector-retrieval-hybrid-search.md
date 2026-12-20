# ADR-004: Vector Storage & Hybrid Retrieval Architecture

## Status

Accepted (2026-11-17 — MVP uses `pgvector/pgvector:pg18` + Postgres FTS behind `IVectorStore`; Qdrant deferred to scale)

## Context & Purpose

Baynun requires grounded, accurate retrieval across indexed customer documents. Pure dense semantic vector search frequently fails on exact identifiers, codes, part numbers, and acronyms, while pure keyword search misses paraphrased concepts. Additionally, multi-tenant isolation requires strict, unbypassable payload filtering so that no customer agent can ever retrieve another workspace's data.

## Current Repository Capability

TurboStarter Core uses PostgreSQL 18. Neither `pgvector` nor an external vector database is configured in the baseline `docker-compose.yml`. TurboStarter AI Kit documentation outlines pgvector usage in `schema/rag.ts`.

## Options Considered

1. **Option A: PostgreSQL with `pgvector` extension only.**
   - _Pros:_ Keeps all data in a single transactional database; ACID compliance; simplifies local development backups.
   - _Cons:_ Heavy vector indexing (HNSW/IVFFlat) impacts main PostgreSQL CPU/memory; sparse vector (BM25) hybrid fusion requires complex `pg_trgm`/full-text search logic; scaling vector queries at volume degrades transactional workloads.
2. **Option B: Dedicated Vector Database (Qdrant) as Primary (Recommended).**
   - _Pros:_ Native hybrid search combining dense vectors and sparse lexical BM25 vectors in a single request; native Reciprocal Rank Fusion (RRF); high-speed payload indexing; strict tenant-partitioned payload filters; production horizontal scalability; Apache-2.0 license.
   - _Cons:_ Introduces a second database service to manage.
3. **Option C: Adapter-based Hybrid Storage Architecture (Recommended Decision).**
   - Implement `IVectorStore` interface in `@workspace/api/src/modules/retrieval/vector-store.ts`.
   - **Primary Engine:** Qdrant (via `@qdrant/js-client-rest`).
   - **Secondary/Fallback Engine:** `pgvector` adapter for single-container development setups where running Qdrant is impractical.

## Retrieval & Grounding Pipeline

1. **Query Normalization:** Clean and strip instruction jailbreak patterns.
2. **Hybrid Search:** Generate dense embedding (e.g. OpenAI `text-embedding-3-small` / Ollama) + sparse lexical weights.
3. **Mandatory Tenant Filter:**
   ```json
   {
     "must": [
       { "key": "workspace_id", "match": { "value": "<active_workspace_id>" } },
       { "key": "agent_id", "match": { "value": "<agent_id>" } },
       { "key": "is_active", "match": { "value": true } }
     ]
   }
   ```
4. **Fusion & Score Thresholding:** RRF score thresholding. Discard chunks below relevance floor (e.g. cosine similarity < 0.65).
5. **Context Assembly:** Bounded token context window (e.g. 4,000 tokens) with source citations, page numbers, and chunk IDs.
6. **Refusal Protocol:** If no chunks meet the threshold, prompt template triggers immediate polite refusal: _"I could not verify that from the available sources."_

## Security Invariants

- Vector payloads MUST contain `workspace_id`, `agent_id`, `source_id`, `chunk_id`, `page_number`.
- Queries without explicit, verified `workspace_id` filter will throw an unrecoverable exception before execution.

## Evaluation

- **Compatibility:** Excellent. HTTP/REST client communicates seamlessly from Hono API.
- **Maintenance Status:** Qdrant is actively maintained with strong enterprise adoption.
- **License:** Apache-2.0.
- **Cost & Operational Burden:** Dockerized Qdrant container is lightweight (<200MB idle RAM); Qdrant Cloud available for hosted staging.
- **Replacement Path:** Abstracted behind `IVectorStore`. Can swap to pgvector, Pinecone, or Milvus with zero domain logic changes.

## Decision & Recommendation

Use **`pgvector/pgvector:pg18` + PostgreSQL Full-Text Search (`tsvector` + RRF)** behind `IVectorStore` for MVP to keep transactional deletes, backups, and operations in a single database. Revisit Qdrant only when vector scale or latency benchmarks justify a separate service.

## Required Approval

Approved (2026-11-17).
