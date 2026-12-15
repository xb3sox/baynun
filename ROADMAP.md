# Baynun — Product & Engineering Roadmap

Purpose: phases and milestones (live priority is the GitHub Project board). Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Current Phase:** Phase 0 (Discovery & Planning)  
**Status:** Approved for Phase 0 Review

---

## 1. Release Milestones & Phase Overview

```mermaid
gantt
    title Baynun Engineering Milestones
    dateFormat  YYYY-MM-DD
    section Discovery & Architecture
    Phase 0: Audit & Planning (Read-Only)          :done, 2026-11-01, 2026-11-05
    section Core Delivery
    Phase 1: Secure Vertical Slice (Agent+PDF+Chat) :active, 2026-11-06, 2026-11-20
    Phase 2: MVP Platform (Crawler, Chatwoot, Billing): 2026-11-21, 2026-12-15
    section Hardening & Enterprise
    Phase 3: Staging Hardening & Evaluations        : 2026-12-16, 2027-01-10
    Phase 4: Enterprise Governance & Scale          : 2027-01-11, 2027-02-01
```

---

## 2. Phase Breakdown & Deliverables

### Phase 0: Audit & Planning (Current Phase)

- **Status:** Complete (Awaiting Human Approval to proceed to Phase 1).
- **Deliverables:**
  - Complete repository, toolchain, and dependency assessment (`docs/archive/reports/REPOSITORY_ASSESSMENT.md`).
  - License audit and TurboStarter Core EULA review (`docs/DEPENDENCY_AND_LICENSE_REVIEW.md`).
  - Core architectural decisions (ADR-001 through ADR-007).
  - Product requirements, data model, security, threat model, testing strategy, and journey maps.
  - Definition of Done, Quality Gates, and GitHub Governance specifications.
  - Phase 1 vertical slice implementation plan (`docs/archive/plans/PHASE_1_PLAN.md`).

### Phase 1: Secure Grounded Vertical Slice

- **Goal:** Deliver one complete, end-to-end grounded agent workflow on local development services: `agent → PDF → tenant-scoped retrieval → cited streaming answer → refusal → tracing → widget → isolation tests`.
- **Key Issues (13-Issue Sequence):**
  - `ISSUE-1`: Tenancy, Authorization, and Storage Boundary Verification.
  - `ISSUE-2`: Agent and Release Database Contracts (`@workspace/db`).
  - `ISSUE-3`: Adapter Interfaces & Contracts (`@workspace/api`).
  - `ISSUE-4`: Secure PDF Upload & Presigned S3 Storage (`@workspace/storage`).
  - `ISSUE-5`: PDF Parsing & Source Lineage (`unpdf` behind `IDocumentParser`).
  - `ISSUE-6`: Idempotent Vector Indexing (`IEmbeddingProvider` + `IVectorStore`).
  - `ISSUE-7`: Workspace-Scoped Retrieval (Mandatory `{ workspace_id }` pre-filter) & Context-Aware Retrieval Benchmarking Harness.
  - `ISSUE-8`: Grounded Streaming Answers & Citation Extraction (Vercel AI SDK).
  - `ISSUE-9`: Unsupported-Answer Refusal Protocol (_"I could not verify that..."_).
  - `ISSUE-10`: OpenTelemetry Tracing Pipeline (Retrieval, Model Calls, Latency, Errors, Tokens, Cost via Langfuse).
  - `ISSUE-11`: Playground Chat UI and Basic Website Widget (`widget.js` + Shadow DOM).
  - `ISSUE-12`: Adversarial Security & Isolation Suite (Prompt Injection, Poisoned Documents, Cross-Workspace Leaks, Canary Tokens).
  - `ISSUE-13`: Chatwoot Escalation Preparation (Handoff contracts & webhook receiver).

### Phase 2: MVP Platform

- **Goal:** Expand ingestion, deliver embeddable widget, connect Chatwoot escalation, and integrate usage-based sandbox billing.
- **Key Issues:**
  - `ISSUE-201`: Multi-Format Ingestion (DOCX, TXT, Markdown, Structured Q&A).
  - `ISSUE-202`: Safe Website Crawler with Socket-Level IP Pinning & SSRF Defenses.
  - `ISSUE-203`: Embeddable Website Widget Bundle (`widget.js`) with Domain Allowlisting.
  - `ISSUE-204`: Hosted Standalone Chat Page (`/chat/[agent_slug]`).
  - `ISSUE-205`: Chatwoot Escalation Adapter & Webhook Bidirectional Sync.
  - `ISSUE-206`: Lead Capture, Thumbs Up/Down Feedback, and Unresolved Inquiries Triage.
  - `ISSUE-207`: Operational Analytics Dashboard (Resolution rate, latency, token costs).
  - `ISSUE-208`: Workspace Quotas & Sandbox Billing Integration (`@workspace/billing`).
  - `ISSUE-209`: Controlled MCP Tool Integration Framework (Owner RBAC, Zod schemas, sandboxed execution, HITL).

### Phase 3: Staging Hardening & Observability

- **Goal:** Automated evaluation suites, Docling container integration, rate limiting, and reproducible staging deployment.
- **Key Issues:**
  - `ISSUE-301`: Docling Parsing Service Deployment (`docling-serve` container).
  - `ISSUE-302`: Automated RAG Triad Benchmark Reports via Ragas.
  - `ISSUE-303`: Tamper-Evident Audit Logging for Privileged Operations.
  - `ISSUE-304`: Rate Limiting & Abuse Prevention Middleware.
  - `ISSUE-305`: OpenTelemetry Tracing via Langfuse Container.
  - `ISSUE-306`: Backup & Disaster Recovery Verification.

### Phase 4: Enterprise Readiness & Extended Capabilities

- **Goal:** Enterprise security governance, export/deletion compliance, visual conversation designer, and regional data residency.
- **Key Issues:**
  - `ISSUE-401`: GDPR & Saudi PDPL Data Export and Cryptographic Deletion Workflows.
  - `ISSUE-402`: Enterprise SAML / SSO Integration Hooks.
  - `ISSUE-403`: Visual Conversation Flow Designer (LangGraph State Graph integration).
  - `ISSUE-404`: Multi-Region Storage & Vector Partitioning Guidance.
  - `ISSUE-405`: Omnichannel Social Extensions (WhatsApp, Messenger, Slack) & Voice Integration.

---

## 3. Formally Deferred Architecture & Capabilities

The following complex AI architectures are formally deferred until real-world empirical benchmarks prove they are strictly necessary:

| Architecture                                         | Current Status | Deferral Justification                                                                                                      | Benchmark Gate for Reconsideration                                                                                             |
| :--------------------------------------------------- | :------------- | :-------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------- |
| **Agentic RAG** (Iterative re-query loops)           | **DEFERRED**   | Multi-second latency (5–15s), high token cost, and unpredictable loop failures in customer support widgets.                 | Reconsidered if complex multi-step reasoning queries fail at > 20% rate on Ragas benchmarks under hybrid retrieval.            |
| **GraphRAG** (Knowledge Graphs & Entity Extraction)  | **DEFERRED**   | Extreme ingestion overhead (~15-20x LLM extraction cost) and fragile graph synchronization for standard business documents. | Reconsidered if cross-document relationship queries fail NDCG@10 threshold (< 0.60) after context-aware chunking.              |
| **Agent-to-Agent (A2A Multi-Agent Teams)**           | **DEFERRED**   | Cascading failure risk, untraceable errors, non-deterministic handoffs, and debugging opacity.                              | Reconsidered only for enterprise cross-department ticket triage after single-agent + MCP reaches verified production maturity. |
| **Visual Conversation Graph Designer**               | **DEFERRED**   | Adds UI/state complexity prematurely; linear grounded RAG covers 95% of customer support journeys.                          | Scheduled for Phase 4 (LangGraph integration).                                                                                 |
| **Social Channels (WhatsApp, Messenger, Instagram)** | **IN SCOPE**   | WhatsApp and email shipped; Instagram and Messenger in progress.                                                            | Tracked in #21.                                                                                                                |
| **Voice & Telephony (Twilio / WebRTC)**              | **IN SCOPE**   | Owner decision 2026-12-08; stack chosen in #481.                                                                            | Tracked in #482.                                                                                                               |

---

## 4. Prioritized Backlog (P0 to P3)

### Priority 0 (Critical MVP Blockers)

- [ ] Agent CRUD & Release Publishing API
- [ ] Tenant Isolation Invariants & Negative Authorization Tests
- [ ] PDF Upload & Text Parsing Pipeline
- [ ] Hybrid Vector Retrieval & Relevance Score Floor
- [ ] Streaming Inference with Inline Citations
- [ ] Strict Refusal Protocol on Ungrounded Context
- [ ] Playground Chat Interface in Dashboard

### Priority 1 (Essential MVP Completeness)

- [ ] Embeddable Widget Script & Shadow DOM Renderer
- [ ] Allowed Domain Origin Validation
- [ ] Chatwoot Escalation & Bidirectional Webhook Handover
- [ ] Lead Capture & Visitor Feedback Collector
- [ ] Token Usage & Estimated Cost Tracking
- [ ] Unresolved Questions Queue
- [ ] Safe Website Crawler with SSRF Defenses

### Priority 2 (Hardening & Quality)

- [ ] Docling Container Parsing Upgrade
- [ ] Automated RAG Triad Benchmark Reports
- [ ] Privileged Operations Audit Log
- [ ] Webhook Replay Protection & Delivery Tracking
- [ ] Staging Docker Deployment Orchestration

### Priority 3 (Post-MVP / Enterprise)

- [ ] Automated User Retention Policies & Deletion Handlers
- [ ] Multi-Language Automated RAG Translations (Arabic RTL Readiness)
- [ ] Custom Model Routing Rules & Enterprise Proxies
