# Wasil — Phase 1 Detailed Implementation Plan & Issue Sequence

> **Archived 2026-12-15 (#843).** Phase 1 is built. Replaced by the GitHub Project board (priority and status) and [ROADMAP.md](../../../ROADMAP.md).

**Version:** 2.0.0-draft  
**Date:** 2026-11-05  
**Milestone:** Phase 1 (Secure Grounded Vertical Slice)  
**Status:** Ready for Phase 1 (M0 Readiness Approved 2026-11-17)  
**Objective:** Deliver an end-to-end, secure, grounded agent conversational vertical slice leveraging TurboStarter Core foundations and local development services without external infrastructure bloat.

---

## 1. Phase 1 Architecture & Execution Overview

Phase 1 proves the entire grounding, citation, refusal, and tenant isolation loop:

```
[Agent Draft & Release] ──► [PDF Document Upload] ──► [Parsing & Semantic Chunking]
                                                               │
                                                               ▼
[Playground / Basic Widget] ◄── [Grounded Streaming + Citations] ◄── [Workspace-Scoped Vector Retrieval]
           │
           └── (If ungrounded) ──► [Polite Refusal: "I could not verify that..."]
```

---

## 2. Dependency-Aware 13-Issue Sequence

```mermaid
flowchart TD
    I1["Issue 1: Tenancy, Auth & Storage Verification"] --> I2["Issue 2: Agent & Release Contracts"]
    I1 --> I3["Issue 3: Adapter Interfaces & Contracts"]
    I2 --> I4["Issue 4: Secure PDF Upload & S3 Storage"]
    I3 --> I4
    I4 --> I5["Issue 5: Parsing & Source Lineage"]
    I5 --> I6["Issue 6: Idempotent Indexing"]
    I6 --> I7["Issue 7: Workspace-Scoped Retrieval"]
    I7 --> I8["Issue 8: Grounded Streaming & Citations"]
    I8 --> I9["Issue 9: Unsupported-Answer Refusal"]
    I8 --> I10["Issue 10: Conversation, Cost & Trace Recording"]
    I9 --> I11["Issue 11: Playground Chat UI"]
    I10 --> I11
    I11 --> I12["Issue 12: Isolation & RAG Evaluations"]
    I12 --> I13["Issue 13: Chatwoot Escalation Preparation"]
```

---

### Issue 1: Verify Tenancy, Authorization, and Storage Boundaries

- **Objective & User Value:** Ensure all tenant isolation assumptions, Better Auth session mechanisms, and S3 storage path scopes are verified against the real PostgreSQL database.
- **Dependencies:** None (First issue).
- **Scope:** Audit and test script verifying active organization resolution, RBAC evaluation, and presigned S3 path prefixing.
- **Exclusions:** No domain tables created yet.
- **Existing Reused:** `@workspace/auth`, `@workspace/db/schema/auth.ts`, `@workspace/storage`.
- **Expected Files:** `packages/api/src/modules/core/test/tenancy-boundary.test.ts`.
- **Interfaces & Contracts:** Better Auth session hooks and `enforceMembership`.
- **Data Impact:** None (read-only verification).
- **Authorization & Tenancy:** Validates that `c.var.user` and active organization ID cannot be spoofed.
- **Security & Privacy:** Verifies session token cryptographic signing and cookie security.
- **Failure & Recovery:** If session resolution fails, halts issue sequence.
- **Tests:** Automated integration test mocking cross-tenant cookies.
- **Observability:** Structured logs via Pino logger.
- **Rollback:** Test file deletion.
- **Definition of Done:** Automated test passes proving unauthenticated or cross-organization requests throw 401/403.
- **Required Approval:** Human review gate before proceeding to Issue 2.

---

### Issue 2: Define Agent and Release Contracts

- **Objective & User Value:** Establish the database schema for agents, versions, releases, and allowed domains, allowing operators to create and version AI agents.
- **Dependencies:** Issue 1.
- **Scope:** Create Drizzle schema in `@workspace/db` (including `CREATE EXTENSION IF NOT EXISTS vector;` in migration), add `agent` and `knowledge` RBAC statements in `packages/auth/src/rbac/{permissions,roles}.ts`, and generate database migration.
- **Exclusions:** No frontend UI; no document ingestion.
- **Existing Reused:** Drizzle ORM, `generateId` from `@workspace/shared/utils`, `organization` table.
- **Expected Files:** `packages/db/src/schema/agents.ts`, `packages/db/src/schema/index.ts`, new migration file.
- **Interfaces & Contracts:** `IAgent`, `IAgentVersion`, `IAgentRelease`, Zod insert/select schemas.
- **Data Impact:** Adds `agent`, `agent_version`, `agent_release`, `allowed_domain` tables with FK to `organization.id`.
- **Authorization & Tenancy:** Strict non-nullable `workspace_id` foreign key with cascade deletion.
- **Security & Privacy:** Uniqueness constraint on `(workspace_id, slug)`.
- **Failure & Recovery:** Forward-only migration; corrective migration generated if schema fix needed.
- **Tests:** Drizzle schema unit test and migration check.
- **Observability:** Migration execution logs in Drizzle Kit.
- **Rollback:** Forward-only migration; revert schema commit and generate a new corrective migration if needed.
- **Definition of Done:** Schema compiles, migration applies cleanly, and seed script inserts a test agent.
- **Required Approval:** Routine local work within approved Phase 1 scope.

---

### Issue 3: Define Parser, Retrieval, Model, Tracing, and Support Adapters

- **Objective & User Value:** Provide clean TypeScript interfaces for all 8 product-owned adapters to prevent vendor lock-in and enable isolated unit testing.
- **Dependencies:** Issue 1.
- **Scope:** Define pure TypeScript interfaces and Zod schemas in `@workspace/api/src/modules/core/contracts/`.
- **Exclusions:** No concrete vendor SDK integrations yet.
- **Existing Reused:** Zod 4.
- **Expected Files:** `packages/api/src/modules/core/contracts/{parser,embedding,vector-store,reranker,model-gateway,trace-provider,evaluation-provider,escalation-provider}.ts`.
- **Interfaces & Contracts:** The 8 core interfaces documented in `docs/CONTRACTS.md`.
- **Data Impact:** None.
- **Authorization & Tenancy:** Mandatory `workspaceId` argument on all contract methods.
- **Security & Privacy:** Interface enforces parameter redaction and input boundary validation.
- **Failure & Recovery:** N/A (type declarations).
- **Tests:** TypeScript compiler check (`tsc --noEmit`).
- **Observability:** N/A.
- **Rollback:** Delete contract files.
- **Definition of Done:** All 8 interfaces export valid TypeScript types and Zod runtime validators without compilation errors.
- **Required Approval:** Routine local work.

---

### Issue 4: Implement Secure PDF Upload and Storage Pipeline

- **Objective & User Value:** Allow operators to safely upload PDF documentation to S3 storage with strict workspace path namespacing and file validation.
- **Dependencies:** Issues 2 and 3.
- **Scope:** Endpoint `POST /api/knowledge/sources/upload-url` and S3 storage verification.
- **Exclusions:** Parsing text from uploaded files (handled in Issue 5).
- **Existing Reused:** `@workspace/storage` (`getUploadUrl`), `@workspace/api/src/middleware.ts`.
- **Expected Files:** `packages/api/src/modules/knowledge/router.ts`, `packages/db/src/schema/knowledge.ts`.
- **Interfaces & Contracts:** `POST /api/knowledge/sources/upload-url`.
- **Data Impact:** Inserts `data_source` with status `pending`.
- **Authorization & Tenancy:** Enforces `knowledge:create` permission and MVP file ceiling (25MB/file, 50 sources/agent; billing tier quotas in P2-17).
- **Security & Privacy:** Magic number verification, 25MB ceiling, S3 key scoped to `${workspace_id}/sources/...`.
- **Failure & Recovery:** Deletes orphaned S3 object if database transaction fails.
- **Tests:** Integration test uploading mock PDF to local MinIO/S3 and asserting presigned URL structure.
- **Observability:** Structured Pino log `source.upload_initiated` (DB `audit_event` persisted starting Issue 10).
- **Rollback:** Remove endpoint and table additions.
- **Definition of Done:** Operator receives valid presigned URL and successfully puts file into S3 bucket under verified tenant prefix.
- **Required Approval:** Routine local work.

---

### Issue 5: Implement Parsing and Source Lineage

- **Objective & User Value:** Extract text from uploaded PDFs while preserving exact page numbers, headings, and chunk lineage for accurate citations.
- **Dependencies:** Issue 4.
- **Scope:** Pure-TypeScript PDF parser (`unpdf`) implementing `IDocumentParser` and semantic chunker.
- **Exclusions:** Dockerized Docling container (deferred to Phase 2).
- **Existing Reused:** `@workspace/shared/logger`.
- **Expected Files:** `packages/api/src/modules/knowledge/parser.ts`, `packages/api/src/modules/knowledge/chunker.ts`.
- **Interfaces & Contracts:** `IDocumentParser`.
- **Data Impact:** Inserts `document_chunk` records in PostgreSQL.
- **Authorization & Tenancy:** All chunks inherit parent source `workspace_id`.
- **Security & Privacy:** Decompression bomb detection (max uncompressed size 50MB).
- **Failure & Recovery:** Marks `data_source.status = 'failed'` with actionable error message on parse error.
- **Tests:** Unit test parsing a multi-page PDF with headers and asserting chunk metadata.
- **Observability:** Logs parsing duration and total extracted chunks.
- **Rollback:** Delete parser adapter and tests.
- **Definition of Done:** PDF is parsed into 500-token chunks with verified page numbers and heading lineage.
- **Required Approval:** Routine local work.

---

### Issue 6: Implement Idempotent Indexing

- **Objective & User Value:** Generate embeddings and store vectors in the vector store with deduplication and transactional job tracking.
- **Dependencies:** Issue 5.
- **Scope:** Background job runner processing `ingestion_job` records with `FOR UPDATE SKIP LOCKED`.
- **Exclusions:** Redis/Trigger.dev external queue.
- **Existing Reused:** `@workspace/db`, Vercel AI SDK embedding utility (`@ai-sdk/openai`).
- **Expected Files:** `packages/api/src/modules/knowledge/indexer.ts`, `packages/api/src/modules/retrieval/vector-store.ts`.
- **Interfaces & Contracts:** `IEmbeddingProvider`, `IVectorStore`.
- **Data Impact:** Updates `ingestion_job.status = 'completed'`, updates `data_source.status = 'ready'`.
- **Authorization & Tenancy:** Chunks and embeddings stored in `document_chunk` (`pgvector`) with mandatory non-nullable `workspace_id`.
- **Security & Privacy:** SHA-256 content hash check skips indexing if identical content already indexed in workspace.
- **Failure & Recovery:** Max 3 retries; failure moves job to `failed` and records diagnostic error.
- **Re-index / Delete Rule:** On source update or deletion, delete all vector points matching `{ workspace_id, source_id }` before upserting new chunks; record `embedding_model` and `embedding_dimensions` on `data_source` and reject mixed-dimension upserts.
- **Tests:** Idempotency test verifying identical file re-upload does not duplicate vector points; re-index test verifying 0 stale points remain for the replaced source.
- **Observability:** Token counts and duration recorded in job logs.
- **Rollback:** Delete vector points and rollback job status.
- **Definition of Done:** Uploaded PDF chunks exist in vector storage with verified metadata and status `ready`.
- **Required Approval:** Routine local work.

---

### Issue 7: Implement Workspace-Scoped Retrieval & Context-Aware Benchmarking Harness

- **Objective & User Value:** Retrieve top-K relevant chunks for user queries with unbypassable tenant filtering, score thresholding, and an automated benchmarking harness evaluating context-aware retrieval against baseline chunking.
- **Dependencies:** Issue 6.
- **Scope:** Hybrid retrieval pipeline implementing `IVectorStore.search` (`pgvector` + Postgres FTS + RRF). Relevance floor calibrated on `docs/fixtures/golden-set-v0.json` (ADR-011). Includes comparative benchmark harness measuring NDCG@10, Recall@5, latency, and ingestion cost between baseline sliding-window chunks and context-aware chunks.
- **Exclusions:** Cross-encoder model re-ranking (pass-through scoring in Phase 1).
- **Existing Reused:** `@workspace/api/src/modules/retrieval/vector-store.ts`.
- **Expected Files:** `packages/api/src/modules/retrieval/retrieval-service.ts`, `packages/api/src/test/retrieval-benchmark.test.ts`.
- **Interfaces & Contracts:** `IVectorStore.search`, `VectorSearchQuery`.
- **Data Impact:** None (read-only query).
- **Authorization & Tenancy:** Strict SQL query filter `WHERE workspace_id = $activeWorkspaceId AND agent_id = $agentId`.
- **Security & Privacy:** Throws unrecoverable error if `workspaceId` is missing from query input.
- **Failure & Recovery:** Returns empty array on retrieval failure; triggers graceful refusal.
- **Tests:** Negative authorization test proving query in Workspace A returns 0 results for Workspace B documents; benchmark comparison test between chunking strategies.
- **Observability:** Emits `vector.retrieve` OpenTelemetry span with retrieval latency, chunk count, and score telemetry.
- **Rollback:** Revert retrieval service logic.
- **Definition of Done:** Retrieval returns relevant chunks for in-domain queries and zero chunks for cross-workspace probes; benchmark script produces comparative report.
- **Required Approval:** Routine local work.

---

### Issue 8: Implement Grounded Streaming Answers and Citation Validation

- **Objective & User Value:** Stream accurate answers to customer questions using Vercel AI SDK, with verified inline citations (`[1]`) linked to source excerpts.
- **Dependencies:** Issue 7.
- **Scope:** Endpoint `POST /api/chat/stream` with SSE token streaming. On turns > 1, a standalone-query rewrite (small model, history-aware) runs before retrieval; turn 1 skips it. Rewrite latency counts toward the TTFT gate (budget: <= 250ms p95); if exceeded or failed, fall back to the raw user message.
- **Exclusions:** Public widget unauthenticated access (Playground authenticated first).
- **Existing Reused:** `streamText`, `createUIMessageStreamResponse` from `ai`, `packages/api/src/modules/ai/router.ts`.
- **Expected Files:** `packages/api/src/modules/chat/router.ts`, `packages/api/src/modules/chat/prompt-builder.ts`.
- **Interfaces & Contracts:** `IModelGateway`.
- **Data Impact:** Inserts `conversation`, `message`, `message_source`.
- **Authorization & Tenancy:** Verifies user workspace membership.
- **Security & Privacy:** Dual-prompt boundary; retrieved context isolated inside `<context>...</context>` XML tags.
- **Failure & Recovery:** Client disconnect aborts model completion to prevent wasted token spend; `onFinish` persists recorded metrics.
- **Tests:** Streaming test asserting SSE chunk format and citation mapping payload; multi-turn follow-up test (pronoun reference) retrieving the correct chunk.
- **Observability:** Tracks prompt tokens, completion tokens, and TTFT latency.
- **Rollback:** Revert chat router.
- **Definition of Done:** User receives streaming response with clickable citation tags resolving to exact PDF excerpts.
- **Required Approval:** Routine local work.

---

### Issue 9: Implement Unsupported-Answer Refusal

- **Objective & User Value:** Prevent hallucination by guaranteeing that questions outside the provided knowledge trigger polite, standardized refusal.
- **Dependencies:** Issue 8.
- **Scope:** Relevance score threshold evaluator (calibrated against `golden-set-v0.json`) and strict refusal prompt injection.
- **Exclusions:** External human escalation (handled in Issue 13).
- **Existing Reused:** `packages/api/src/modules/chat/prompt-builder.ts`.
- **Expected Files:** `packages/api/src/modules/chat/refusal-guard.ts`.
- **Interfaces & Contracts:** `IRefusalGuard`.
- **Data Impact:** Messages marked with `is_refusal = true`.
- **Authorization & Tenancy:** Workspace-scoped refusal configuration.
- **Security & Privacy:** Prevents indirect prompt extraction by refusing unverified instructions.
- **Failure & Recovery:** If retrieval score is below the calibrated threshold, model output is bypassed and standard refusal streamed directly: _"I could not verify that from the available sources."_
- **Tests:** RAG refusal test with synthetic out-of-domain queries asserting 100% refusal rate.
- **Observability:** Logs refusal event count for analytics triage.
- **Rollback:** Revert refusal guard rules.
- **Definition of Done:** 100% of out-of-domain test queries trigger the exact approved refusal text.
- **Required Approval:** Routine local work.

---

### Issue 10: Implement OpenTelemetry Tracing Pipeline (Retrieval, Model Calls, Latency, Errors, Tokens, Cost)

- **Objective & User Value:** Instrument end-to-end OpenTelemetry (OTEL) tracing tracking retrieval durations, model invocations, time-to-first-token (TTFT), error events, token metrics, and computed USD costs for every conversation turn.
- **Dependencies:** Issues 8 and 9.
- **Scope:** Implement `ITraceProvider` with OpenTelemetry SDK and Langfuse OTLP exporter. Record database cost ledger (`ai_cost_event`) with foreign-keyed organization mapping.
- **Exclusions:** Full self-hosted Langfuse Kubernetes cluster (local Langfuse/OTEL collector in Phase 1).
- **Existing Reused:** `@workspace/monitoring`, `@workspace/shared/logger`.
- **Expected Files:** `packages/db/src/schema/operations.ts`, `packages/api/src/modules/core/adapters/trace-adapter.ts`, `packages/api/src/lib/otel.ts`.
- **Interfaces & Contracts:** `ITraceProvider`.
- **Data Impact:** Inserts `ai_cost_event` record per completion.
- **Authorization & Tenancy:** Cost events foreign-keyed to `organization.id`.
- **Security & Privacy:** Automatic PII scrubbing (emails, phone numbers, credit card tokens) prior to trace dispatch.
- **Failure & Recovery:** Asynchronous trace dispatch failures do not block streaming to the client.
- **Tests:** Unit tests verifying cost computation for `gpt-4o-mini` and verifying all required OTEL span attributes are present.
- **Observability:** Emits structured OTEL spans: `chat.request`, `vector.retrieve`, `model.generate`, `guardrail.evaluate`.
- **Rollback:** Revert telemetry adapter and schema additions.
- **Definition of Done:** Every conversation turn emits complete OTEL spans with token counts, latency, and cost, and records to the database cost ledger.
- **Required Approval:** Routine local work.

---

### Issue 11: Implement Playground Chat UI

- **Objective & User Value:** Provide a pre-publication testing Playground in the operator dashboard that streams answers, displays citations, and adheres to WCAG 2.2 AA.
- **Dependencies:** Issues 8 and 9.
- **Scope:** Minimal Dashboard Playground view (`apps/web/src/app/[locale]/dashboard/[organization]/agents/[agentId]/playground`) for operator testing. (Public embeddable website widget and its abuse/rate-limit controls are scoped to Phase 2).
- **Exclusions:** Public widget (`widget.js`), lead forms, and thumbs-up feedback (Phase 2).
- **Existing Reused:** `@workspace/ui-web` styling tokens and chat primitives (`bubble`, `message-scroller`).
- **Expected Files:** `apps/web/src/app/[locale]/dashboard/[organization]/agents/[agentId]/playground/page.tsx`.
- **Interfaces & Contracts:** `POST /api/chat/stream`.
- **Data Impact:** Creates playground session in `conversation`.
- **Authorization & Tenancy:** Dashboard requires active session + `enforceMembership`.
- **Security & Privacy:** Zero secrets exposed to browser.
- **Failure & Recovery:** Persists conversation ID locally; on disconnect, reloads stored history and offers retry of the last turn.
- **Tests:** Playwright Playground integration test checking streaming, citation drawer, and keyboard navigation.
- **Observability:** Browser console error suppression and network timeout tracking.
- **Rollback:** Remove playground page.
- **Definition of Done:** Operator tests agent in Playground, streams answer, and views clickable citations.
- **Required Approval:** Routine local work.

---

### Issue 12: Add Adversarial Security & Isolation Suite (Prompt Injection, Poisoned Docs, Cross-Workspace, Data Leakage)

- **Objective & User Value:** Automated verification proving tenant isolation, jailbreak resistance, poisoned document defense, and zero cross-workspace data leakage.
- **Dependencies:** Issues 1 through 11.
- **Scope:** Vitest test suites executing direct and indirect prompt injections, poisoned document chunks, cross-tenant DB isolation queries, canary token extraction, and the 50-question golden set (`docs/fixtures/golden-set-v0.json`).
- **Exclusions:** Production load testing & Ragas Python evals (Phase 3).
- **Existing Reused:** Vitest runner, `packages/api/src/utils/test/`.
- **Expected Files:** `packages/api/src/test/rag-evaluations.test.ts`, `packages/api/src/test/security-adversarial.test.ts`, `packages/api/src/test/security-isolation.test.ts`.
- **Interfaces & Contracts:** `IEvaluationProvider`.
- **Data Impact:** Ephemeral test fixtures purged post-run.
- **Authorization & Tenancy:** Automated cross-tenant penetration tests verifying 100% rejection.
- **Security & Privacy:** Tests direct/indirect prompt injections, poisoned documents (false overrides), and canary token leakage.
- **Failure & Recovery:** Strict 3-attempt rule applied to any test failure.
- **Tests:** Complete adversarial evaluation and isolation suite run.
- **Observability:** Generates evaluation summary report in markdown.
- **Rollback:** Revert test additions.
- **Definition of Done:** 0 cross-tenant leaks; 0 canary token exposures; 100% valid citation IDs; calibrated refusal accuracy verified on `golden-set-v0.json`.
- **Required Approval:** Routine local work.

---

### Issue 13: Prepare Chatwoot Escalation as Next Approved Slice

- **Objective & User Value:** Lay the architectural foundation, webhook receiver, and integration contracts for Chatwoot human escalation.
- **Dependencies:** Issue 12.
- **Scope:** Schema extensions, Chatwoot adapter skeleton, and inbound webhook signature validator.
- **Exclusions:** Full production Chatwoot container orchestration (Phase 2).
- **Existing Reused:** Hono router, crypto HMAC verification.
- **Expected Files:** `packages/api/src/modules/escalation/chatwoot-adapter.ts`, `packages/api/src/modules/escalation/webhook.ts`.
- **Interfaces & Contracts:** `IEscalationProvider`.
- **Data Impact:** Schema preparation for `chatwoot_mapping` and `webhook_deliveries`.
- **Authorization & Tenancy:** Webhook events strictly mapped to verified workspace inbox IDs.
- **Security & Privacy:** Validates `X-Chatwoot-Signature` with replay attack prevention (< 5 minutes).
- **Failure & Recovery:** Invalid signatures rejected with HTTP 401; duplicate webhook IDs ignored idempotently.
- **Tests:** Mock webhook test asserting signature verification and message deduplication.
- **Observability:** Audit event `escalation.webhook_received` logged.
- **Rollback:** Remove escalation router.
- **Definition of Done:** Adapter compiles, mock webhook signature verifies, and handoff contracts are ready for Phase 2 activation.
- **Required Approval:** Human review gate before activating live Chatwoot sync.

---

## 4. Phase 1 Measurable Acceptance Gates

Before declaring Phase 1 complete and initiating staging deployment, the implementation must pass all 5 measurable quality gates defined in [`docs/QUALITY_GATES.md`](../../QUALITY_GATES.md):

| Category        | Metric / Gate              | Required Threshold                  | Verification Method                             |
| :-------------- | :------------------------- | :---------------------------------- | :---------------------------------------------- |
| **Security**    | Cross-Tenant Data Bleed    | Exactly **0** leaks                 | Negative auth DB integration test suite         |
| **Citation**    | Citation Validity          | Exactly **100%** chunk-verified IDs | JSON schema & citation ID validator             |
| **Citation**    | Refusal Precision          | Calibrated on golden set (≥ 50 Q)   | Evaluation dataset with out-of-domain questions |
| **Latency**     | Time to First Token (TTFT) | < **800ms** (p95, warm local)       | Synthetic streaming benchmark                   |
| **Latency**     | Hybrid Retrieval Latency   | < **150ms** (p95)                   | Vector query timer telemetry                    |
| **Reliability** | Ingestion Failure Rate     | < **1.0%**                          | Local PDF fixture test suite                    |

---

## 5. Explicitly Deferred Capabilities

The following features and complex architectures are formally out of scope for Phase 1 and deferred until empirical benchmarks justify their inclusion:

- **Agentic RAG (Autonomous Multi-Turn Search Loops):** Deferred until standard hybrid retrieval is empirically proven insufficient on complex multi-hop benchmark datasets.
- **GraphRAG (Knowledge Graph & Entity Extraction):** Deferred due to extreme ingestion compute/token overhead; evaluated only if cross-document relationship queries fail benchmarks.
- **Agent-to-Agent (A2A Multi-Agent Teams):** Deferred to prevent cascading failure loops, untraceable latency, and debugging opacity; single grounded agent + MCP tools is sufficient.
- **Visual Conversation Workflows / State Graph Designer:** Deferred to Phase 4 (ADR-010).
- **Social & Messaging Channels (WhatsApp, Messenger, SMS):** Deferred to Phase 3.
- **Outbound Campaigns & Proactive Triggers:** Deferred to Phase 4.
- **Voice, Audio & Telephony Integrations:** Unscheduled (post-Phase 4).
