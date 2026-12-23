# Baynun — Architecture

Purpose: architecture, boundaries and the reasons behind them. Last reviewed: 2026-12-22.

How the system works today. Parts not built yet are marked **Planned**. Decisions, with status and date: [`docs/DECISIONS.md`](docs/DECISIONS.md). Deployment: [`docs/runbooks/deploy.md`](docs/runbooks/deploy.md) and [`docs/runbooks/supabase-vercel.md`](docs/runbooks/supabase-vercel.md).

---

## 1. Principles

1. **Extend, never rebuild.** Build on the TurboStarter Core packages (`@workspace/auth`, `@workspace/db`, `@workspace/billing`, `@workspace/storage`, `@workspace/ui-web`). No parallel foundations.
2. **Modular monolith.** Domain logic lives in `packages/api/src/modules/`. No microservices.
3. **Ports and adapters.** The model gateway, embeddings, vector store, reranker, parser, web search, escalation, evaluation and tracing sit behind interfaces we own, in `packages/api/src/modules/core/contracts/`.
4. **Tenant isolation at every layer.** `workspace_id` is checked in middleware (`enforceMembership`), in every query, in storage paths and in vector search. PostgreSQL row-level security is **Planned** (Phase 4, [ADR-002](docs/decisions/ADR-002-tenant-isolation-workspace-mapping.md)); no table has it today. Rules: [`DATA_MODEL.md`](DATA_MODEL.md).
5. **Slow work is a job.** Parsing, crawling, indexing and outbound sends run in the worker, and must be safe to retry.

---

## 2. Components and why

| Area             | Choice                                                                                           | Why                                                                                                                                |
| :--------------- | :----------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| SaaS foundation  | TurboStarter Core ([ADR-001](docs/decisions/ADR-001-turbostarter-core-reuse.md))                 | Auth, RBAC, billing, storage and UI already exist                                                                                  |
| Web              | Next.js App Router (`apps/web`), which also serves the API                                       | One deployable for UI and API                                                                                                      |
| API              | Hono (`packages/api`), mounted at `/api`                                                         | Typed RPC client, small, already in the base                                                                                       |
| Background work  | Polling worker (`apps/worker`) on Postgres, `FOR UPDATE SKIP LOCKED`                             | No extra queue to run; a workflow engine is deferred ([ADR-021](docs/decisions/ADR-021-durable-workflow-engine.md))                |
| Database         | PostgreSQL + Drizzle                                                                             | Type-safe SQL, one transactional store                                                                                             |
| Vector search    | `pgvector` + Postgres full-text search, fused with RRF                                           | Deletes and backups stay in one database; Qdrant is deferred ([ADR-004](docs/decisions/ADR-004-vector-retrieval-hybrid-search.md)) |
| Document parsing | TypeScript parsers in the worker process                                                         | No extra service; a Docling container is **Planned** ([ADR-003](docs/decisions/ADR-003-document-ingestion-parsing-boundary.md))    |
| Models           | AI SDK (`ai`) behind `IModelGateway` ([ADR-005](docs/decisions/ADR-005-model-gateway-ai-sdk.md)) | One streaming and tool-calling API across providers                                                                                |
| Human handoff    | Built-in inbox, plus Chatwoot, Zendesk, Freshdesk and HubSpot adapters                           | Works alone; also fits a team's existing helpdesk ([ADR-006](docs/decisions/ADR-006-human-escalation-chatwoot.md))                 |
| AI tracing       | OpenTelemetry over OTLP/HTTP, to any collector                                                   | No vendor lock-in; Langfuse is proposed, not adopted ([ADR-009](docs/decisions/ADR-009-langfuse-ai-observability.md))              |
| Tools            | HTTP actions and remote MCP servers, enabled by the owner                                        | Typed inputs, approval for state changes, no arbitrary plugins                                                                     |

Also rejected at the start: Express, Fastify and NestJS (API); Prisma, TypeORM and MongoDB (data); Weaviate (vectors). Alternatives for the other choices are in their ADRs.

---

## 3. System overview

```mermaid
flowchart TB
    Site["Customer website"] --> Widget["Baynun widget"]
    Channels["WhatsApp, email, Telegram, Meta, voice"]
    Browser["Dashboard"]
    Clients["API and MCP clients"]

    subgraph Web ["apps/web"]
        API["Hono API (/api)"]
    end
    Worker["apps/worker"]

    Widget --> API
    Channels --> API
    Browser --> API
    Clients --> API

    API --> PG[("PostgreSQL + pgvector")]
    API --> S3[("S3 storage")]
    API --> Models["Model providers"]
    API --> Tools["HTTP actions, remote MCP servers"]
    API --> Desk["Helpdesk (optional)"]
    Worker --> PG
    Worker --> S3
    Worker --> Models
    Worker --> Channels
    API -.-> OTLP["OTLP collector (optional)"]
    Worker -.-> OTLP
```

Routes and auth per route family: [`docs/API.md`](docs/API.md). Worker loops: `apps/worker/src/index.ts`.

---

## 4. Trust boundaries

1. **Untrusted:** website visitors and the host page, uploaded files, crawled pages, retrieved text, tool results, and webhook bodies until their signature or token is verified.
2. **Ingress (Hono middleware and routers):** session and membership checks, API keys, widget origin and visitor token, rate limits, body size limits.
3. **Application:** handlers with a verified `workspace_id`. Vector search throws before querying when it is missing (`assertWorkspaceId`).
4. **Parsing:** PDF and XLSX files are parsed in worker threads with a memory cap and a hard timeout; every file has size limits (`packages/api/src/modules/knowledge/parser.ts`). This is a thread, not a container: stronger isolation comes with the planned Docling container.
5. **Outbound calls to customer-supplied URLs** go through `packages/api/src/modules/core/safe-http.ts` (SSRF guard).

Threats and controls: [`THREAT_MODEL.md`](THREAT_MODEL.md), [`SECURITY.md`](SECURITY.md).

---

## 5. Main flows

### 5.1 Knowledge ingestion

1. The dashboard asks for an upload URL, sends the file straight to S3, then queues the source. Pasted text and website crawls are queued directly.
2. The API writes the `data_source` and an `ingestion_job` row. A source has at most one active job.
3. A worker claims the job, renews a lease while it runs, then parses, chunks, embeds and writes `document_chunk` rows.
4. A failed attempt is retried with backoff, up to a limit. A job whose worker died is requeued by the reaper.
5. Only sources with status `ready` are searched.

Vectors are comparable only within one embedding space. Each source records where its vectors came from, and a mismatch is refused, not searched ([ADR-012](docs/decisions/ADR-012-embedding-provenance-and-dimension-migration.md), [migration runbook](docs/runbooks/embedding-dimension-migration.md)).

### 5.2 Grounded reply

1. Check the caller, limits and agent status; load the published release.
2. Load history from the database. History sent by a client is ignored.
3. Screen for injection, then rewrite the query while the visitor's own words are searched.
4. Hybrid search (dense + full-text, RRF) filtered by `workspace_id` and `agent_id`, then an optional rerank.
5. No chunk reaches the grounding threshold: refuse and record an `unresolved_inquiry`. There is never a wider or cross-workspace search. Turns answered by a directive, tool, web search, procedure or clarifying question have their own rules in `packages/api/src/modules/chat/service.ts`.
6. Otherwise stream the reply, then store the message, its sources and the cost (`ai_cost_event`).

If the agent's model fails to open its stream, the platform's chat model answers. If the platform model itself fails, there is no second fallback.

Threshold, timeouts and budgets: [`docs/QUALITY_GATES.md`](docs/QUALITY_GATES.md).

---

## 6. Tracing

`createTraceProvider` (`packages/api/src/modules/core/adapters/trace-adapter.ts`) records each step twice: as an OpenTelemetry span, exported only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and as a log line.

- **Spans:** `chat.request`, `query.rewrite`, `vector.retrieve`, `model.generate`, `guardrail.evaluate`, `chat.budget`.
- **Exported attributes:** trace, workspace and agent ids, model, token counts, and `db.system` on retrieval. Scores, cost and per-step timings are only in the log line.
- **Privacy:** emails, phone numbers, card numbers and tokens are masked by pattern before export and logging. Names and free text are not.

Running it: [`docs/OPERATIONS.md`](docs/OPERATIONS.md) section 1.

---

## 7. Tools and MCP

**Baynun as a client.** An agent may call HTTP actions and tools of remote MCP servers during a chat.

1. **Owner only:** adding, enabling and approving tools needs `agent:tools`.
2. **Typed:** arguments are checked against the tool's stored schema before any call.
3. **Approval:** a state-changing tool, or one marked as needing approval, waits for the owner in Baynun.
4. **Injection guard:** once untrusted content is in the turn, a call runs only with values the visitor wrote (`packages/api/src/modules/chat/tool-call-policy.ts`).
5. **Bounded:** calls per turn, time and response size are capped, and URLs pass the SSRF guard. Baynun never hosts or runs MCP servers.

**Baynun as a server.** `/api/v1/mcp` lets a client list agents, add knowledge and read conversation stats. It needs a workspace API key with scopes, offers only the tools those scopes allow, and audits every call (`packages/api/src/modules/public-api/mcp.ts`).

---

## 8. Chunking

Chunks target about 1,800 characters with a 240-character overlap (`packages/api/src/modules/knowledge/chunker.ts`).

Embedding each chunk with its document title and heading is built but **off** (`KNOWLEDGE_CHUNK_CONTEXT`). Turn it on by default only after a live eval gains at least 3 points of dialect grounding with no slice losing more than 2 (#623).

---

## 9. Deferred on purpose

| Pattern                      | Why not now                                                               |
| :--------------------------- | :------------------------------------------------------------------------ |
| Agentic RAG (search loops)   | Slow and unpredictable for live chat; risk of endless tool loops and cost |
| GraphRAG                     | High ingestion cost and graph upkeep for little gain on support documents |
| Agent-to-agent (multi-agent) | Cascading failures, hard to trace and audit                               |

Reconsider only if evals show multi-hop failures that hybrid search, reranking and chunk context cannot fix.

---

## 10. Decision records

All ADRs with status and date: [`docs/DECISIONS.md`](docs/DECISIONS.md). Files: [`docs/decisions/`](docs/decisions/).
