# ADR-010: Technology Stack Selection & Framework Resolutions

## Status

Accepted (Subject to Phase 0 Human Review)

## Context & Purpose

To deliver functional outcomes comparable to leading customer AI platforms (Chatbase, Botpress, Respond.io, Intercom, CustomGPT, Voiceflow, Rasa, Copilot Studio) without copying proprietary code, trade dress, or pixel designs, Baynun must establish a definitive, coherent technology stack. This ADR resolves 7 key technology comparisons, evaluates licensing and multi-tenant SaaS rights, and locks in a single unified architecture.

---

## 1. Resolved Technology Comparisons

### 1.1 Orchestration Framework: Haystack vs LlamaIndex vs Vercel AI SDK

- **Haystack:** Apache-2.0. Python-centric. Strong pipeline model, but requires running Python services for core request handling.
- **LlamaIndex:** MIT. Python & TypeScript (`llamaindex`). High abstraction overhead; duplicative with TurboStarter's existing AI dependencies.
- **Vercel AI SDK (`ai`):** Apache-2.0. Native TypeScript, already installed in `@workspace/api` and `apps/web`. Zero proxy latency; first-class streaming (`streamText`), tool calling, structured outputs, and React hooks (`useChat`).
- **Decision:** **REJECT Haystack and LlamaIndex**. **ACCEPT Vercel AI SDK** as the native TypeScript agent orchestration layer.

### 1.2 Vector Retrieval: pgvector vs Qdrant

- **pgvector:** PostgreSQL License. Native to Postgres, but base `postgres:18-alpine` in `docker-compose.yml` does not compile it; lacks native sparse BM25 fusion; indexing competes for transactional DB CPU/RAM.
- **Qdrant:** Apache-2.0. Standalone, purpose-built vector search engine. Native hybrid search (dense embeddings + sparse BM25 lexical tokens in one query), server-side Reciprocal Rank Fusion (RRF), hard unbypassable payload pre-filtering on `{ workspace_id, agent_id }`, and snapshot backups.
- **Decision:** **ACCEPT Qdrant as Primary Vector Store**. **DEFER / KEEP pgvector as Secondary fallback adapter** in `IVectorStore`.

### 1.3 Agent & Workflow Execution: PydanticAI vs LangGraph vs Vercel AI SDK Tool Calling

- **PydanticAI:** MIT. Python-only agent framework. Incompatible with Node.js/Next.js runtime boundary without IPC overhead.
- **LangGraph:** MIT. Heavy cyclic graph state machine for multi-agent workflows. Unnecessary for Phase 1 & MVP customer Q&A; adds severe cognitive and operational overhead.
- **Vercel AI SDK Tool Calling:** Native TypeScript, type-safe Zod tool schemas, procedural execution within Hono routes.
- **Decision:** **REJECT PydanticAI**. **DEFER LangGraph** to Phase 4 (advanced visual conversation graph designer). **ACCEPT Vercel AI SDK procedural tool calling** for Phase 1 & MVP.

### 1.4 Human Escalation Desk: Chatwoot vs LibreDesk

- **LibreDesk:** AGPL-3.0. GNU Affero General Public License triggers strict network-copyleft obligations requiring disclosure of proprietary application source code over a network. Highly risky for commercial SaaS. Early-stage project.
- **Chatwoot Community Edition:** MIT License for all code outside `/enterprise`. Over 20,000 GitHub stars, mature omnichannel inbox, active maintenance, native mobile apps, and public REST API / signed webhooks.
- **Decision:** **ACCEPT Chatwoot Community Edition (MIT)** via adapter. **REJECT LibreDesk** due to AGPL-3.0 copyleft risk and low maturity.

### 1.5 AI Observability: Langfuse vs Opik

- **Opik (Comet ML):** Apache-2.0. High-quality emerging platform, but smaller community and TypeScript ecosystem compared to Langfuse.
- **Langfuse:** Open-core MIT (platform core and TypeScript SDK are MIT). Purpose-built for LLM engineering with deep native Vercel AI SDK integration, visual waterfall trace graphs, prompt versioning, token cost ledgers, and OpenTelemetry standards.
- **Decision:** **ACCEPT Langfuse (MIT)** behind `ITraceProvider`. **DEFER Opik** as an alternative OpenTelemetry exporter.

### 1.6 Evaluation Framework: Ragas vs LangWatch

- **LangWatch:** Apache-2.0 core / proprietary enterprise. Primarily an observability platform, duplicating Langfuse's role.
- **Ragas:** Apache-2.0. The industry-standard quantitative RAG evaluation harness (Context Relevance, Faithfulness/Groundedness, Answer Relevance) for synthetic test fixtures and continuous evaluation.
- **Decision:** **ACCEPT Ragas (Apache-2.0)** for RAG Triad offline and CI benchmarking behind `IEvaluationProvider`. **REJECT LangWatch** to avoid duplicate observability tooling.

### 1.7 Ingestion Parser & Gateway: Docling and LiteLLM Suitability

- **IBM Docling:** MIT. Outstanding table, layout, and heading extraction from PDF, DOCX, PPTX, and XLSX. Highly suitable when isolated in a standalone container (`docling-serve` HTTP microservice).
  - _Decision:_ **ACCEPT Docling (MIT)** containerized for Phase 2, with lightweight pure-TypeScript parser (`unpdf`) for Phase 1.
- **LiteLLM:** MIT. Python-based proxy server. Adding a proxy hop between Hono API and LLM providers introduces 50–150ms token latency and extra container maintenance without benefit, since Vercel AI SDK already routes multi-provider completions in TypeScript.
  - _Decision:_ **REJECT LiteLLM as mandatory runtime dependency**. **ACCEPT native Vercel AI SDK multi-provider routing**.

---

## 2. Summary of Component Classifications

| Framework / Tool         |   Status   | Primary Reason                                                                |
| :----------------------- | :--------: | :---------------------------------------------------------------------------- |
| **TurboStarter Core**    | **ACCEPT** | Authoritative SaaS backbone (Auth, Tenancy, RBAC, Billing, Storage, UI).      |
| **Vercel AI SDK (`ai`)** | **ACCEPT** | Native TypeScript streaming, agent tools, and provider routing.               |
| **Qdrant**               | **ACCEPT** | Apache-2.0, hybrid dense/sparse BM25, native RRF, tenant payload filtering.   |
| **Chatwoot CE**          | **ACCEPT** | MIT, mature helpdesk, REST API & signed webhooks, zero core forks.            |
| **Langfuse**             | **ACCEPT** | MIT, native OpenTelemetry AI traces, prompt versioning, cost tracking.        |
| **Ragas**                | **ACCEPT** | Apache-2.0, standard RAG Triad evaluation metrics.                            |
| **Docling**              | **ACCEPT** | MIT, containerized HTTP parsing service (Phase 2).                            |
| **unpdf**                | **ACCEPT** | MIT, pure-TypeScript PDF extraction for Phase 1 vertical slice.               |
| **pgvector**             | **DEFER**  | Maintained as secondary fallback adapter behind `IVectorStore`.               |
| **LangGraph**            | **DEFER**  | Cyclic state graphs deferred to Phase 4 visual conversation designer.         |
| **Opik**                 | **DEFER**  | Compatible alternative exporter, deferred behind `ITraceProvider`.            |
| **Haystack**             | **REJECT** | Python-centric runtime breaks Node.js boundary; duplicates AI SDK.            |
| **LlamaIndex**           | **REJECT** | Heavy redundant abstraction layer.                                            |
| **PydanticAI**           | **REJECT** | Python-only; incompatible with TypeScript monorepo API layer.                 |
| **LibreDesk**            | **REJECT** | AGPL-3.0 network copyleft risk; immature community.                           |
| **LangWatch**            | **REJECT** | Redundant with Langfuse observability.                                        |
| **LiteLLM**              | **REJECT** | Adds proxy latency hop and Python maintenance; Vercel AI SDK routes natively. |

## Required Approval

Human review required prior to Phase 1 implementation.
