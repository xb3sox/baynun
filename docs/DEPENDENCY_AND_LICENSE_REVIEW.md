# Baynun — Dependency, Technology & License Evaluation

Purpose: stack choices and license checks. Last reviewed: 2026-12-15.

**Version:** 3.0.0-draft  
**Date:** 2026-11-05  
**Assessment Phase:** Phase 0 Extension & Technology Stack Resolution  
**Status:** Approved for Phase 0 Review

---

## 1. TurboStarter Core EULA Review

The repository contains an authoritative `LICENSE.md` governing TurboStarter Core:

- **Licensor:** Bartosz Zagrodzki
- **License Type:** TurboStarter End User License Agreement (EULA)
- **Governing Law:** Laws of Poland (Warsaw jurisdiction)

### Permitted Rights Under EULA (Section 2)

1. **End Product Creation:** Licensee is authorized to install and use the Software to create unlimited End Products (commercial or free SaaS applications, such as Baynun).
2. **Distribution of End Products:** Licensee may sell, distribute, and operate End Products for end users.
3. **Modification:** Code modification is permitted solely for the creation and operation of End Products.
4. **Client Projects:** Permitted as part of a service, provided the raw template source is not distributed standalone.

### Critical Restrictions & Prohibitions (Section 3)

1. **No Standalone Redistribution:** Prohibited from redistributing, reselling, or licensing TurboStarter or its source code as a template, starter, or boilerplate.
2. **Seat Licensing Requirement:** Team usage mandates one purchased license (seat) per individual accessing the code (including employees and external contractors). Seat-sharing is prohibited.
3. **No Direct Derivative Competitor:** Prohibited from creating a competing starter kit or template using substantially similar code or architecture.
4. **No Public Source Disclosure:** Do not disclose private TurboStarter core code, private documentation, or large patches publicly.

### Commercial Clearance Status

- **Status:** `VERIFIED` for internal development and End Product SaaS operation (Baynun platform).
- **Seat Compliance:** Human team leads must confirm that all participating developer and reviewer accounts hold valid individual seat licenses.
- **Redistribution Rights:** `PROHIBITED` for starter kits; `AUTHORIZED` for SaaS End Products where customers access the hosted platform or embedded widget.

---

## 2. In-Depth Primary Technology Evaluation & Framework Resolutions

Per Section 4 and Section 6 of the controlling prompt, a rigorous evaluation of all proposed technologies and alternative comparisons was conducted against technical compatibility, licensing, multi-tenant SaaS restrictions, network-copyleft risks, operational complexity, and replaceability:

```
┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                    Technology Stack Resolution Matrix                                            │
├───────────────────────┬──────────────┬──────────────┬──────────────┬──────────────────┬───────────┬──────────────┤
│ Technology / Option   │ Exact License│ SaaS Freedom │ Copyleft Risk│ Deployment Model │ Decision  │ Justification│
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ TurboStarter Core     │ EULA         │ Unlimited End│ None (Private│ Monorepo Core    │ ACCEPT    │ Reuse 100% of│
│                       │ (Commercial) │ Products     │ Commercial)  │                  │           │ foundations. │
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ Vercel AI SDK (`ai`)  │ Apache-2.0   │ Full SaaS    │ None         │ In-Process Node  │ ACCEPT    │ Native TS,   │
│                       │              │ Permitted    │ (Permissive) │ Library          │           │ streaming-1st│
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ Qdrant                │ Apache-2.0   │ Full SaaS    │ None         │ Standalone Docker│ ACCEPT    │ Native hybrid│
│                       │              │ Permitted    │ (Permissive) │ Container        │ (Primary) │ BM25 & RRF.  │
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ Chatwoot CE           │ MIT License  │ Full SaaS    │ None (Non-EE │ Standalone Rails │ ACCEPT    │ Mature desk, │
│                       │ (Dual-Core)  │ Permitted    │ directory)   │ Container / Cloud│           │ REST & hooks.│
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ Langfuse              │ MIT License  │ Full SaaS    │ None (Non-EE │ Standalone Docker│ ACCEPT    │ OpenTelemetry│
│                       │ (Dual-Core)  │ Permitted    │ directory)   │ Container / Cloud│           │ AI tracing.  │
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ Ragas                 │ Apache-2.0   │ Full SaaS    │ None         │ Offline Python   │ ACCEPT    │ Standard RAG │
│                       │              │ Permitted    │ (Permissive) │ Worker / CI      │           │ Triad metrics│
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ IBM Docling           │ MIT License  │ Full SaaS    │ None         │ Standalone HTTP  │ ACCEPT    │ Outstanding  │
│                       │              │ Permitted    │ (Permissive) │ Service (Py)     │ (Phase 2) │ tables/layout│
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ unpdf                 │ MIT License  │ Full SaaS    │ None         │ In-Process TS    │ ACCEPT    │ Zero-infra   │
│                       │              │ Permitted    │ (Permissive) │ Library          │ (Phase 1) │ PDF parser.  │
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ pgvector              │ PostgreSQL   │ Full SaaS    │ None         │ PostgreSQL       │ DEFER     │ Secondary    │
│                       │ License      │ Permitted    │ (Permissive) │ Extension        │           │ adapter.     │
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ LangGraph             │ MIT License  │ Full SaaS    │ None         │ Library          │ DEFER     │ Cyclic graphs│
│                       │              │ Permitted    │ (Permissive) │                  │ (Phase 4) │ for visual UI│
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ Opik (Comet ML)       │ Apache-2.0   │ Full SaaS    │ None         │ Standalone Docker│ DEFER     │ Alternative  │
│                       │              │ Permitted    │ (Permissive) │ Container        │           │ OTEL exporter│
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ Haystack              │ Apache-2.0   │ Full SaaS    │ None         │ Python Service   │ REJECT    │ Python-only; │
│                       │              │ Permitted    │ (Permissive) │                  │           │ duplicates TS│
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ LlamaIndex            │ MIT License  │ Full SaaS    │ None         │ Library          │ REJECT    │ Heavy layer; │
│                       │              │ Permitted    │ (Permissive) │                  │           │ redundant.   │
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ PydanticAI            │ MIT License  │ Full SaaS    │ None         │ Python Library   │ REJECT    │ Python-only; │
│                       │              │ Permitted    │ (Permissive) │                  │           │ runtime gap. │
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ LibreDesk             │ AGPL-3.0     │ RESTRICTED   │ SEVERE       │ Web Service      │ REJECT    │ AGPL network-│
│                       │ (Copyleft)   │ FOR SAAS     │ (Network)    │                  │           │ copyleft risk│
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ LangWatch             │ Apache / EE  │ Full SaaS    │ None         │ Web Service      │ REJECT    │ Redundant to │
│                       │              │ Permitted    │              │                  │           │ Langfuse.    │
├───────────────────────┼──────────────┼──────────────┼──────────────┼──────────────────┼───────────┼──────────────┤
│ LiteLLM               │ MIT License  │ Full SaaS    │ None         │ Python Proxy     │ REJECT    │ Adds proxy   │
│                       │              │ Permitted    │ (Permissive) │ Container        │ (Runtime) │ latency hop. │
└───────────────────────┴──────────────┴──────────────┴──────────────┴──────────────────┴───────────┴──────────────┘
```

---

## 3. Head-to-Head Comparison Analyses

### 3.1 Haystack vs LlamaIndex vs Vercel AI SDK

- **Analysis:** Haystack (Apache-2.0) is a Python-native pipeline framework. LlamaIndex (MIT) is primarily Python with an emerging TypeScript port (`llamaindex`), but introduces a heavy abstraction layer. TurboStarter Core already includes Vercel AI SDK (`ai: 7.0.57`), which is native TypeScript, streaming-first, and natively integrated with React 19 hooks and Hono endpoints.
- **Verdict:** **REJECT Haystack and LlamaIndex**. **ACCEPT Vercel AI SDK**.

### 3.2 pgvector vs Qdrant

- **Analysis:** `pgvector` operates inside PostgreSQL with transactional ACID guarantees, but `postgres:18-alpine` in `docker-compose.yml` does not compile it out-of-the-box. More critically, pgvector lacks native sparse lexical BM25 vector fusion, requiring manual `tsvector` joins. Qdrant (Apache-2.0) provides native dense + sparse BM25 hybrid search, server-side Reciprocal Rank Fusion (RRF), hard unbypassable boolean payload pre-filtering on `{ workspace_id, agent_id }`, and snapshotting.
- **Verdict:** **ACCEPT Qdrant as Primary**. **DEFER pgvector as Secondary Fallback Adapter** in `IVectorStore`.

### 3.3 PydanticAI vs LangGraph vs Vercel AI SDK Tool Calling

- **Analysis:** PydanticAI (MIT) is strictly Python. LangGraph (MIT) is designed for complex cyclic state machines and multi-agent loops, which adds unnecessary cognitive and runtime complexity for Phase 1 and MVP customer Q&A. Vercel AI SDK provides native, type-safe procedural tool calling with Zod schemas in TypeScript.
- **Verdict:** **REJECT PydanticAI**. **DEFER LangGraph** to Phase 4 (visual workflow designer). **ACCEPT Vercel AI SDK Tool Calling** for Phase 1–3.

### 3.4 Chatwoot vs LibreDesk (Critical License Analysis)

- **Analysis:** LibreDesk is licensed under **GNU Affero General Public License v3.0 (AGPL-3.0)**. Under AGPL-3.0, running the software over a network can trigger copyleft obligations requiring the operator to disclose the complete source code of the interacting application. This presents an unacceptable legal risk for a commercial SaaS product. In contrast, Chatwoot Community Edition is licensed under the permissive **MIT License** (for all code outside the proprietary `enterprise/` directory). Chatwoot has over 20,000 GitHub stars, mature mobile apps, and official REST API/webhooks.
- **Verdict:** **ACCEPT Chatwoot Community Edition (MIT)**. **REJECT LibreDesk** due to AGPL-3.0 network copyleft risks and immature ecosystem.

### 3.5 Langfuse vs Opik

- **Analysis:** Opik (Comet ML) is Apache-2.0, with an emerging TypeScript SDK. Langfuse is open-core MIT (core platform and TypeScript SDK are MIT), with thousands of production deployments, first-class Next.js / OpenTelemetry support, native prompt versioning, visual span waterfalls, and token cost tracking.
- **Verdict:** **ACCEPT Langfuse (MIT)** behind `ITraceProvider`. **DEFER Opik** as an alternative OpenTelemetry exporter.

### 3.6 Ragas vs LangWatch

- **Analysis:** LangWatch is an observability and guardrail dashboard, directly duplicating Langfuse. Ragas (Apache-2.0) is the de facto benchmark standard for quantitative RAG Triad evaluations (Context Relevance, Groundedness, Answer Relevance).
- **Verdict:** **ACCEPT Ragas (Apache-2.0)** for offline/CI evaluation suites behind `IEvaluationProvider`. **REJECT LangWatch**.

### 3.7 Docling and LiteLLM Suitability

- **Docling Suitability:** State-of-the-art document conversion (PDF, DOCX, PPTX, XLSX) preserving reading order and table structure. Must run in a standalone container (`docling-serve` HTTP service) to isolate PyTorch memory consumption. Highly suitable for Phase 2.
  - _Verdict:_ **ACCEPT Docling (MIT)** containerized for Phase 2 behind `IDocumentParser`.
- **LiteLLM Suitability:** LiteLLM is an OpenAI-compatible proxy server written in Python. While useful for teams with heterogeneous backend stacks, inserting LiteLLM adds 50–150ms of network proxy latency to every streaming token and requires maintaining an extra Python service. Vercel AI SDK already routes multi-provider completions directly in TypeScript.
  - _Verdict:_ **REJECT LiteLLM as a mandatory runtime component**. **ACCEPT Vercel AI SDK native routing**.

---

## 4. Policy for Introducing Dependencies

1. **Check Existing Code:** Verify whether `@workspace/shared`, `@workspace/storage`, or `@workspace/ui-web` already has a comparable utility.
2. **Narrowest Workspace:** Install dependencies only in the specific package (`pnpm add -F @workspace/api <pkg>`), never at the monorepo root unless it is workspace-wide tooling.
3. **No Unsafe Licenses:** Strictly reject AGPL-3.0, SSPL, or ambiguous source-available licenses in application dependencies.
