# Baynun — Target Architecture & System Design

Purpose: target architecture and system design. Last reviewed: 2026-12-15.

**Version:** 2.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review  
**Architecture Style:** Modular Monolith with Product-Owned Service Adapters

---

## 1. Architectural Principles & Selected Topology

1. **Extend, Never Rebuild:** Build directly on TurboStarter Core foundations (`@workspace/auth`, `@workspace/db`, `@workspace/billing`, `@workspace/storage`, `@workspace/ui-web`). Never create parallel foundational engines.
2. **Modular Monolith First:** Maintain domain logic within the TypeScript monorepo packages (`packages/api/src/modules/`) before introducing microservices.
3. **Strict Port & Adapter Boundaries:** Every external dependency (LLM model provider, vector database, document parser, human helpdesk, AI tracing) interacts strictly through a product-owned TypeScript interface defined in [`docs/CONTRACTS.md`](docs/CONTRACTS.md).
4. **Defense-in-Depth Tenant Isolation:** Tenant ownership (`workspace_id`) is verified at every layer: HTTP session middleware (`enforceMembership` on `/:id`), mandatory scoped-repository helpers, storage paths, and vector payloads. PostgreSQL Row-Level Security (RLS) is deferred to Phase 4.
5. **Asynchronous Heavy Processing:** Any operation taking > 3 seconds (document parsing, website crawling, bulk indexing) executes as an idempotent background job.

---

## 2. Selected Architecture & Primary Component Decisions

| System Area          | Selected Component                                                                                                                                                    | Rejected Alternatives                        | Justification                                                                                                                                         |
| :------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SaaS Foundation**  | TurboStarter Core                                                                                                                                                     | Custom build, third-party BaaS               | Battle-tested Better Auth, RBAC, multi-provider billing, S3 storage, and accessible UI already verified in repo.                                      |
| **API Framework**    | Hono 4 (`packages/api`)                                                                                                                                               | Express, Fastify, NestJS                     | High performance, native edge/node support, RPC typing, existing Hono router structure.                                                               |
| **Transactional DB** | PostgreSQL 18 + Drizzle ORM                                                                                                                                           | Prisma, TypeORM, MongoDB                     | Native in TurboStarter Core; type-safe SQL, fast migrations, strong ACID guarantees.                                                                  |
| **Vector Storage**   | **`pgvector` (`pgvector/pgvector:pg18`) + Postgres FTS** behind `IVectorStore` (Qdrant deferred, [ADR-004](docs/decisions/ADR-004-vector-retrieval-hybrid-search.md)) | Pinecone, Milvus, Weaviate                   | Single-DB ACID deletes and backups for MVP; hybrid dense + `tsvector` RRF; Qdrant behind `IVectorStore` when scale requires.                          |
| **Document Parser**  | **Pure-TS Parser (Phase 1) ➔ Containerized Docling (Phase 2)**                                                                                                        | In-process Python bindings, Unstructured API | In-process Python violates container boundaries; Docling container provides state-of-the-art table/reading order extraction behind `IDocumentParser`. |
| **Model Gateway**    | Vercel AI SDK (`ai`)                                                                                                                                                  | LiteLLM container, raw provider SDKs         | Already installed in monorepo; standardizes streaming, tool calling, and multi-provider fallbacks with zero extra infrastructure.                     |
| **Human Escalation** | **Chatwoot Community Edition** via REST/Webhooks                                                                                                                      | Custom live chat desk, Intercom closed API   | MIT-licensed open-core helpdesk; seamless bidirectional handover without maintaining custom chat agent apps.                                          |
| **AI Observability** | **Langfuse** via OpenTelemetry                                                                                                                                        | Custom DB logging, proprietary SaaS          | Open-core MIT license, purpose-built for LLM tracing, prompt versioning, and cost tracking with PII redaction.                                        |
| **Tool Execution**   | **Controlled MCP (Approved & Permissioned Only)**                                                                                                                     | Unconstrained tool agents, arbitrary plugins | Strict permission boundaries, admin approval gates, typed Zod schemas, and sandboxed execution.                                                       |

---

## 3. High-Level System Architecture

```mermaid
flowchart TB
    subgraph ClientLayer ["Client Layer"]
        HostWeb["Customer Website (Host)"] -- loads script --> Widget["Baynun Widget (Shadow DOM / iframe)"]
        Browser["Admin / Operator Browser"] --> WebApp["Next.js 16 App Router (apps/web)"]
    end

    subgraph APILayer ["API & Ingestion Layer (Hono 4 / packages/api)"]
        HonoAPI["Hono API Router (/api)"]
        AuthMiddleware["Better Auth Session Guard"]
        TenantGuard["Workspace Context & RBAC Guard"]
        RateLimiter["Rate Limit & Quota Guard"]

        HonoAPI --> AuthMiddleware --> TenantGuard --> RateLimiter

        RateLimiter --> AgentRouter["/api/agents/*"]
        RateLimiter --> KnowledgeRouter["/api/knowledge/*"]
        RateLimiter --> ChatRouter["/api/chat/* (Streaming)"]
        RateLimiter --> WidgetRouter["/api/widget/* (Public)"]
        RateLimiter --> EscalationRouter["/api/escalation/*"]
    end

    subgraph DomainCore ["Domain Core & Product-Owned Adapters"]
        ModelGateway["IModelGateway\n(Vercel AI SDK)"]
        RetrievalEngine["IVectorStore & IReranker\n(pgvector + FTS Hybrid + RRF)"]
        ParserAdapter["IDocumentParser\n(TypeScript / Docling)"]
        EscalationAdapter["IEscalationProvider\n(Chatwoot API)"]
        TraceAdapter["ITraceProvider\n(Langfuse / OTEL)"]
    end

    subgraph DataStorage ["Data & Storage Layer"]
        PostgresDB[("PostgreSQL 18\n(Drizzle ORM)")]
        VectorDB[("Vector Storage\n(pgvector in PostgreSQL)")]
        S3Storage[("S3 Blob Storage\n(@workspace/storage)")]
    end

    subgraph ExternalServices ["External Providers"]
        OpenAI["OpenAI / Anthropic / Gemini"]
        DoclingService["Docling Parsing Container"]
        ChatwootDesk["Chatwoot Helpdesk"]
        LangfuseServer["Langfuse Tracing"]
    end

    WidgetRouter --> ChatRouter
    ChatRouter --> RetrievalEngine
    ChatRouter --> ModelGateway
    ChatRouter --> TraceAdapter
    KnowledgeRouter --> ParserAdapter
    EscalationRouter --> EscalationAdapter

    ModelGateway --> OpenAI
    RetrievalEngine --> VectorDB
    ParserAdapter --> DoclingService
    ParserAdapter --> S3Storage
    EscalationAdapter --> ChatwootDesk
    TraceAdapter --> LangfuseServer

    AgentRouter --> PostgresDB
    KnowledgeRouter --> PostgresDB
    ChatRouter --> PostgresDB
    WebApp --> HonoAPI
```

---

## 4. Trust Boundaries & Security Enclaves

1. **Untrusted Boundary (Public Internet):**
   - Public Website Visitors and Host DOM.
   - Files uploaded by users (treated as potentially malicious decompression bombs).
   - Inbound Webhook Payloads (unverified until HMAC signature is validated).
2. **DMZ / Ingress Boundary (Edge & Hono Middleware):**
   - Session authentication (`enforceAuth`).
   - Workspace ownership verification (`enforceMembership`).
   - Allowed domain verification for widget origins.
3. **Trusted Enclave (Application Core & Repositories):**
   - Server-side domain handlers running in Node 24.
   - Parameterized PostgreSQL queries with non-nullable `workspace_id`.
   - Mandatory `workspace_id` / `agent_id` filters on every pgvector query.
4. **Isolated Worker Enclave:**
   - Standalone Docling container parsing untrusted files with strict CPU and memory limits.

---

## 5. End-to-End Data Flows

### 5.1 Document Ingestion Flow

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Workspace Admin
    participant Web as Web Dashboard
    participant API as Hono API
    participant S3 as S3 Storage
    participant Parser as IDocumentParser (Docling)
    participant Vec as IVectorStore (pgvector)
    participant DB as PostgreSQL (Drizzle)

    Admin->>Web: Uploads knowledge file (e.g. PDF)
    Web->>API: POST /api/knowledge/sources/upload-url
    API->>API: Verify workspace quota & permissions
    API-->>Web: Presigned S3 PUT URL
    Web->>S3: Uploads raw file directly
    Web->>API: POST /api/knowledge/sources/process
    API->>DB: Insert data_source & ingestion_job (status: queued)
    API->>Parser: Dispatch parse job (file URL, chunk options)
    Parser->>S3: Fetch raw document
    Parser->>Parser: Extract text, tables, structure & chunk
    Parser-->>API: Chunks array with metadata & page numbers
    API->>API: Generate embeddings via IEmbeddingProvider
    API->>Vec: Write embeddings to document_chunk with mandatory workspace_id filter
    API->>DB: Upsert document_chunks & update ingestion_job (status: completed)
    API-->>Web: Ingestion complete & ready for retrieval
```

### 5.2 Customer Conversation & Grounded Streaming Flow

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Website Visitor
    participant Widget as Baynun Widget
    participant API as Hono Public Chat API
    participant Vec as IVectorStore (pgvector)
    participant Gateway as IModelGateway
    participant Trace as ITraceProvider (Langfuse)
    participant DB as PostgreSQL

    Customer->>Widget: Sends question ("What is your refund policy?")
    Widget->>API: POST /api/widget/chat (stream: true)
    API->>API: Validate Origin domain against agent allowed_domains
    API->>API: Resolve agent published release & prompt template
    API->>Vec: Hybrid query (dense HNSW + Postgres FTS, RRF) with {workspace_id, agent_id}
    Vec-->>API: Top matching chunks with similarity scores
    alt No chunk with dense relevance score >= 0.25
        API->>Widget: Stream polite refusal: "I could not verify that from the available sources."
        API->>Trace: Record ungrounded refusal event
    else Chunks match grounding threshold
        API->>Gateway: streamText(systemPrompt + retrievedChunks + history)
        Gateway-->>API: Token stream
        API-->>Widget: Stream text with inline citations [1]
        API->>Trace: Emit generation span with token counts & latency
    end
    API->>DB: Persist conversation, message, citations, token costs
```

---

## 6. OpenTelemetry Tracing & Observability Architecture

Baynun implements standard OpenTelemetry (OTEL) instrumentation across all inference, retrieval, and ingestion paths:

```mermaid
flowchart LR
    SpanReq["chat.request Span"] --> SpanRet["vector.retrieve Span\n(dense + FTS latency)"]
    SpanReq --> SpanModel["model.generate Span\n(TTFT, tokens, cost)"]
    SpanReq --> SpanGuard["guardrail.evaluate Span\n(grounding score, refusal)"]
    SpanReq --> SpanDB["db.persist Span"]

    SpanReq -.->|OTLP / Protobuf| OTELCollector["OpenTelemetry Collector / Langfuse"]
```

### OTEL Semantic Conventions for AI

- `gen_ai.system`: Provider (`openai`, `anthropic`, `google`).
- `gen_ai.request.model`: Model identifier (e.g. `gpt-4o-mini`).
- `gen_ai.usage.input_tokens`: Prompt token count.
- `gen_ai.usage.output_tokens`: Completion token count.
- `gen_ai.usage.cost_usd`: Calculated USD cost per turn.
- `db.system`: `pgvector`.
- `db.vector.retrieval_ms`: Duration of hybrid search.
- `db.vector.matches_count`: Number of chunks above threshold.
- `error.type` & `error.message`: Standardized error telemetry.
- **Privacy Standard:** PII masking (regex scrubbing for emails, phone numbers, credit card numbers) is performed _before_ exporting telemetry to external collectors.

---

## 7. Model Context Protocol (MCP) Integration Boundary

Model Context Protocol (MCP) tool integrations are strictly bounded and permission-controlled:

1. **Approved Tool Register:** Agents cannot call unverified MCP servers. Tools must be explicitly registered and approved by a Workspace Owner (`agent:tools` permission).
2. **Schema Enforcement:** Every MCP tool exposes a strict JSON/Zod input/output schema. Unvalidated or schema-violating parameters are rejected before dispatch.
3. **Least Privilege & HITL:**
   - **Read-Only Tools:** (e.g., knowledge search, order status) execute within strict per-session rate limits.
   - **State-Mutating Tools:** (e.g., issuing refunds, changing account email, executing transactions) require **Human-in-the-Loop (HITL)** approval via Chatwoot operator escalation or visitor confirmation tokens.
4. **Process Sandboxing:** MCP server processes run isolated in ephemeral network namespaces without direct access to the host file system or internal network routes.
5. **No Direct Ambient Prompts:** MCP server system prompts are sanitized and cannot override agent core instructions or leak tenant boundaries.

---

## 8. Context-Aware Retrieval Benchmarking Framework

To maximize answer faithfulness while controlling latency and cost, Baynun establishes an automated benchmarking framework comparing **Context-Aware Chunking** against the **Baseline Chunking**:

- **Baseline Chunking:** Sliding window chunking (512 tokens with 64-token overlap). Fast, low ingestion cost, but loses document-level context and section hierarchy.
- **Context-Aware Chunking:** Prepends chunk with parent document summary, section path (`breadcrumb`), and table headers prior to vectorization and BM25 tokenization.
- **Benchmark Evaluation Metrics:**
  - `NDCG@10` & `Recall@5`: Measuring retrieval quality on complex multi-hop queries.
  - `Faithfulness / Groundedness`: Measuring factual alignment of generated answers.
  - `Ingestion Latency & Cost`: Measuring embedding and indexing time/cost per 1,000 pages.
- **Adoption Criterion:** Context-aware chunking will become the default only if benchmark results demonstrate >= **15% improvement in NDCG@10** without increasing retrieval p95 latency beyond **200ms**.

---

## 9. Explicit Deferral of Complex RAG Architectures

The following advanced architectures are intentionally deferred until real operational benchmarks prove standard hybrid retrieval is insufficient:

1. **Agentic RAG (Iterative Multi-Turn Search Loops):**
   - _Deferred Reason:_ High, unpredictable latency (5–15 seconds), potential infinite tool-call loops, high token expenditure, and low user tolerance in public customer support widgets.
2. **GraphRAG (Knowledge Graphs & Entity-Relation Extraction):**
   - _Deferred Reason:_ Enormous ingestion compute overhead (up to 20x cost increase for LLM entity extraction), complex graph maintenance, and marginal benefits for structured/unstructured customer support PDFs.
3. **Agent-to-Agent (A2A Multi-Agent Orchestration):**
   - _Deferred Reason:_ Cascading failure modes, untraceable errors, non-deterministic handoffs, and operational fragility. A single grounded agent backed by deterministic tools and human escalation provides superior reliability and auditability.

- **Activation Gate:** These architectures will be reconsidered only if the RAG Triad evaluation suite reveals systematic multi-hop reasoning failures on approved enterprise datasets that cannot be resolved by hybrid retrieval, re-ranking, and context-aware chunking.

---

## 10. Architectural Decision Records (ADRs)

- **[ADR-001](docs/decisions/ADR-001-turbostarter-core-reuse.md):** TurboStarter Core Reuse & Architectural Foundations
- **[ADR-002](docs/decisions/ADR-002-tenant-isolation-workspace-mapping.md):** Tenant Isolation & Workspace Mapping
- **[ADR-003](docs/decisions/ADR-003-document-ingestion-parsing-boundary.md):** Document Ingestion & Multi-Format Parsing Strategy
- **[ADR-004](docs/decisions/ADR-004-vector-retrieval-hybrid-search.md):** Vector Storage & Hybrid Retrieval Architecture
- **[ADR-005](docs/decisions/ADR-005-model-gateway-ai-sdk.md):** Model Gateway & Provider Routing Architecture
- **[ADR-006](docs/decisions/ADR-006-human-escalation-chatwoot.md):** Human Support Escalation & Chatwoot Integration
- **[ADR-007](docs/decisions/ADR-007-embeddable-widget-architecture.md):** Embeddable Website Widget Architecture
- **[ADR-008](docs/decisions/ADR-008-background-job-orchestration.md):** Background Ingestion & Job Queue Architecture
- **[ADR-009](docs/decisions/ADR-009-langfuse-ai-observability.md):** AI Observability, Tracing & Prompt Management Architecture
