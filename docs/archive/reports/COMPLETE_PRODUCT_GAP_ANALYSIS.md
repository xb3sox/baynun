# Wasil — Comprehensive Product & Engineering Gap Analysis

> **Archived 2026-12-15 (#843).** Point-in-time report from the project start. Replaced by GitHub issues and the board for gaps, and the [docs index](../../README.md) for current docs.

**Version:** 1.0.0  
**Date:** 2026-11-05  
**Scope:** Full-Product Completeness Audit (SaaS, RAG, Channels, Escalation, Security, Evals, Ops)  
**Status:** PROPOSED — awaiting human review

---

## Executive Summary

This gap analysis audits the entire Wasil architecture and product plan against leading customer AI operations platforms (Chatbase, Intercom, Botpress, Voiceflow, CustomGPT). While Phase 0 and Phase 1 plans establish strong foundations (multi-tenancy, pure-TS streaming, hybrid vector retrieval, Qdrant/PostgreSQL boundaries, Chatwoot handoff), this review identifies **10 critical operational, architectural, and lifecycle gaps** that must be addressed to deliver a complete, market-grade product.

---

## 1. Product, Pricing & SaaS Entitlements

### Current Plan

- TurboStarter billing provides subscriptions, checkout, and portal integration.
- `ai_cost_event` records prompt/completion tokens and estimated USD costs per turn.

### Material Gaps & Missing Capabilities

1. **Hard Quota Enforcement vs. Overage Billing:**
   - No mechanism defined when a workspace hits its monthly message, token, or storage quota.
   - _Missing Behavior:_ Does the public widget refuse with a graceful notice, display a maintenance banner, or allow soft overages billed at the end of the billing cycle?
2. **Entitlement Matrix & Feature Gating:**
   - No code or schema mapping plan tiers (e.g. Starter, Pro, Enterprise) to specific capabilities:
     - Number of active agents (e.g., 1 vs 5 vs unlimited).
     - Storage allocation (e.g., 100MB vs 10GB).
     - Monthly message allowance (e.g., 1,000 vs 50,000).
     - Custom branding removal / whitelabeling.
     - Custom domains and SLA escalations.
3. **Workspace Onboarding & Multi-Seat Management:**
   - No defined zero-state onboarding wizard for new sign-ups (e.g., guided: Upload 1 Doc ➔ Pick Persona ➔ Test in Playground in 60s).
   - Team invitations lack granular role templates (e.g., `Agent Editor`, `Knowledge Operator`, `Billing Manager`).

### Remediation

- Create `packages/billing/src/entitlements.ts` linking subscription tier to hard resource caps.
- Add quota enforcement middleware in `POST /api/widget/chat` checking `workspace.current_month_messages < workspace.plan_message_limit`.
- Define graceful widget behavior when quota is exhausted: _"This assistant is temporarily unavailable due to monthly service limits. Please contact support."_

---

## 2. Knowledge Ingestion, Parsing & Content Lifecycle

### Current Plan

- Pure-TS `unpdf` parser for Phase 1; containerized IBM Docling for Phase 2.
- S3 upload via presigned URLs; `data_source` and `document_chunk` tables.

### Material Gaps & Missing Capabilities

1. **Incremental Crawling & Stale Content Invalidation:**
   - Websites update continuously. Current plan lacks automatic periodic re-crawling (e.g. daily/weekly sitemap checks).
   - _Dangling Vectors Risk:_ When a website page or PDF is updated or deleted, old chunks must be atomically purged from Qdrant. Without atomic upsert/delete transaction coordination, outdated answers persist and contaminate retrieval.
2. **Tabular & Structured Data Support:**
   - No native parser for CSV, XLSX, or structured JSON Q&A pairs (critical for eCommerce product catalogs and pricing sheets).
3. **Embedding Model Migration Strategy:**
   - If OpenAI or another provider updates an embedding model (e.g. `text-embedding-3-small` ➔ `text-embedding-4`), mixing vector dimensions in Qdrant will crash the index.
   - _Missing:_ `embedding_model` and `embedding_dimension` tracking on `data_source` and `document_chunk`.
4. **Multilingual & Non-Latin Content Segmentation:**
   - Sliding-window character/token chunking naive to non-Latin languages (e.g., Arabic, Hebrew, CJK) where character-to-token ratios and word boundaries differ drastically.

### Remediation

- Add `last_synced_at`, `sync_schedule`, and `embedding_model` columns to `data_source`.
- Implement atomic vector pruning: delete all Qdrant vectors matching `{ source_id: id }` prior to indexing new chunks.
- Add pure-TS CSV/JSON parser module in `IDocumentParser` for structured tables.

---

## 3. Multi-Turn Conversational Retrieval & Indexing

### Current Plan

- Single-turn hybrid retrieval (dense + sparse BM25) with reciprocal rank fusion (RRF) and 0.65 cosine threshold.

### Material Gaps & Missing Capabilities

1. **Contextual Query Reformulation (Multi-Turn Chat Failure):**
   - Naive vector search queries the raw user message. If a visitor asks:
     - _Turn 1:_ "How much is the enterprise plan?"
     - _Turn 2:_ "Does it include 24/7 phone support?"
   - Raw retrieval on Turn 2 searches _"Does it include 24/7 phone support?"_ without the word "enterprise", retrieving unrelated generic support chunks.
   - _Critical Missing Component:_ A conversational query rewriter that synthesizes chat history into a standalone retrieval prompt before querying Qdrant.
2. **Hybrid Search Score Calibration:**
   - Raw Qdrant RRF scores range from 0.00 to ~0.03, while cosine similarity ranges from -1.0 to 1.0. Hardcoding a 0.65 threshold without normalizing hybrid ranks causes false-negative refusals.

### Remediation

- Implement `QueryReformulationService` in `packages/api/src/modules/retrieval/` using a fast, low-cost model (`gpt-4o-mini` / `claude-3-5-haiku`) to produce standalone search terms on turns > 1.
- Calibrate the refusal threshold explicitly against dense cosine distance while using sparse BM25 for ranking re-ordering.

---

## 4. Agent Studio, Prompts, Actions & Configuration

### Current Plan

- `agent` and `agent_version` tables store system prompt, model, temperature, max tokens, and refusal phrase.
- Admin dashboard playground view for pre-publication inspection.

### Material Gaps & Missing Capabilities

1. **Starter Questions & Suggested Prompts:**
   - Empty chat windows create visitor hesitation. Leading platforms support 3–4 clickable starter prompts (e.g. _"What are your business hours?"_, _"How do I track my order?"_).
2. **Schedule-Aware & Business Hours Behavior:**
   - No mechanism to adjust agent messaging based on company operating hours (e.g., offering human escalation during 9am–5pm, but switching to email capture at night).
3. **Prompt Variables & Dynamic Injection:**
   - Lack of standard variable interpolation in system prompts: `{company_name}`, `{current_date}`, `{visitor_name}`, `{visitor_email}`.
4. **Simple HTTP Actions / Webhook Builder:**
   - While MCP covers enterprise tools, small businesses need no-code REST action triggers (e.g., fetch order status from Shopify or trigger a Zapier webhook).

### Remediation

- Add `suggested_prompts` (array of strings) and `business_hours` (timezone, start/end time, offline message) to `agent_version`.
- Implement dynamic template variable expansion prior to model invocation.

---

## 5. Customer Widget & Embedded Experience

### Current Plan

- Vanilla TypeScript loader + Shadow DOM container (`widget.js`) with domain allowlisting and streaming markdown.

### Material Gaps & Missing Capabilities

1. **Branding, Styling & Whitelabeling:**
   - Current plan lacks customization schema for widget branding: primary accent color, custom avatar, widget position (bottom-right vs bottom-left), custom launcher icon, and "Powered by Wasil" badge removal.
2. **Offline & Network Drop Resiliency:**
   - If a mobile user locks their phone or loses cellular connection mid-stream, the SSE connection drops.
   - _Missing:_ SSE reconnection protocol with `Last-Event-ID` and IndexedDB local conversation caching.
3. **Custom Domains for Standalone Chat:**
   - Hosted chat `/chat/[agent_slug]` currently lacks custom domain CNAME support (e.g., `ai.customerbrand.com`).
4. **Visitor Notification & Email Fallback:**
   - If an agent escalates to human and the visitor closes the browser tab, the human reply is lost unless an email notification is dispatched.

### Remediation

- Add `branding` column (`jsonb`: primary color, logo URL, position, sound toggle, badge display) to `agent`.
- Implement LocalStorage persistence and automatic SSE reconnection in `widget.js`.
- Add visitor email notification worker when human agents respond in escalated conversations.

---

## 6. Human Support Escalation & Helpdesk Operations

### Current Plan

- Chatwoot Community Edition integration via REST API v1 and signed inbound webhooks.

### Material Gaps & Missing Capabilities

1. **Human-to-AI Handback Lifecycle:**
   - Current plan handles AI ➔ Human handoff, but does not define what happens when the human operator resolves the ticket in Chatwoot. Does the AI bot re-engage if the visitor sends another message?
2. **Agent Online / Availability Check:**
   - If no human agents are logged into Chatwoot or all are busy, the agent should not promise _"Connecting you with a team member now..."_. It must detect team availability and offer offline ticket creation instead.
3. **Visitor Media & Attachment Handling:**
   - Customers frequently send screenshots of error codes. The current widget and API do not support visitor file uploads or multimodal image analysis.

### Remediation

- Implement `conversation.status` state machine: `bot_active` ➔ `escalated` ➔ `human_resolved` ➔ `bot_active`.
- Query Chatwoot Inbox availability API before initiating escalation.
- Add offline lead capture form fallback when human agents are unavailable.

---

## 7. Continuous Improvement, Unresolved Triage & Evals

### Current Plan

- Langfuse AI tracing, token costs ledger, and automated Ragas benchmark tests.

### Material Gaps & Missing Capabilities

1. **Dedicated Unresolved Inquiries Triage Queue:**
   - When an agent refuses an answer, where does the question go?
   - _Missing:_ A dedicated `unresolved_inquiry` table and dashboard triage view allowing operators to group identical questions, review frequency, and click "Add to Knowledge Base" to create a structured Q&A pair in one click.
2. **Golden Dataset Management & Regression Guard:**
   - Before publishing `agent_version_2`, an operator needs to run a 50-question regression test suite in the UI to confirm that new prompts or documents didn't break existing good answers.
3. **Visitor CSAT & Sentiment Analytics:**
   - Thumbs up/down captured in `feedback`, but no aggregate CSAT reporting or sentiment categorization dashboard.

### Remediation

- Add `unresolved_inquiry` table in `packages/db/src/schema/conversations.ts`.
- Build "One-Click Q&A" workflow in dashboard turning frequent ungrounded queries into verified knowledge.
- Implement pre-release regression evaluation runner in `Agent Studio`.

---

## 8. Security, Privacy, Retention & Compliance

### Current Plan

- Better Auth session guards, unbypassable `workspace_id` vector filtering, SSRF crawler protections, and canary token tests.

### Material Gaps & Missing Capabilities

1. **Automated Data Retention & Scrubbing (GDPR / Saudi PDPL):**
   - Customer chats accumulate sensitive conversations. Current plan has no automated retention policies (e.g. auto-delete messages older than 90 days).
2. **Cryptographic Tenant Purge (Right to be Forgotten):**
   - When a tenant cancels their account, customer data must be wiped across PostgreSQL, S3, Langfuse traces, and Qdrant vector points.
   - _Missing:_ A transactional deletion orchestration job verified by a post-purge orphan check (target: 0 orphaned vectors).
3. **Client-Side Masking in Storage:**
   - PII is scrubbed before OpenTelemetry export, but raw customer messages in the database could store credit cards or passwords unless sanitized at ingress.

### Remediation

- Add `data_retention_days` setting to `workspace`.
- Implement background cron worker purging conversations and message records exceeding retention limits.
- Implement `TenantPurgeService` executing hard multi-datastore cascading deletions.

---

## 9. Infrastructure, Operations & Disaster Recovery

### Current Plan

- Local Docker Compose services, PostgreSQL 18, Qdrant REST client, S3 bucket storage.

### Material Gaps & Missing Capabilities

1. **Vector Index & Database Snapshot Synchronization:**
   - If PostgreSQL is restored to point-in-time 10:00 AM, but Qdrant snapshot is from 12:00 PM, vector IDs in `document_chunk` will be desynchronized.
   - _Missing:_ Coordinated snapshot and backup runbook across relational and vector stores.
2. **Queue Architecture & Memory Limits:**
   - Parsing large multi-megabyte PDFs in-process can crash Node.js runtime with Out-Of-Memory (OOM) errors.
   - _Missing:_ Isolated worker process (`apps/worker`) dedicated to document parsing and background embedding generation.

### Remediation

- Separate heavy ingestion jobs into a dedicated background worker container with isolated CPU/RAM limits.
- Create automated backup script linking PostgreSQL backup LSN with Qdrant collection snapshot metadata.

---

## 10. Summary Matrix of Required Additions

| Dimension      | Missing Component                                       | Priority     | Recommended Target Phase |
| :------------- | :------------------------------------------------------ | :----------- | :----------------------- |
| **SaaS**       | Hard Quota Enforcement & Overage Logic                  | High         | Phase 2                  |
| **SaaS**       | Feature Tier Entitlement Gatekeeper                     | Medium       | Phase 2                  |
| **RAG**        | Multi-Turn Conversational Query Reformulation           | **Critical** | **Phase 1 (Issue 8)**    |
| **RAG**        | Atomic Vector Purge on Re-index/Delete                  | **Critical** | **Phase 1 (Issue 6)**    |
| **RAG**        | `embedding_model` & `dimension` Column Tracking         | High         | Phase 1 (Issue 6)        |
| **Widget**     | Custom Branding & Whitelabeling Schema                  | High         | Phase 2                  |
| **Widget**     | Suggested Starter Prompts                               | Medium       | Phase 2                  |
| **Widget**     | Network Disconnect & SSE Reconnection (`Last-Event-ID`) | High         | Phase 1 (Issue 11)       |
| **Escalation** | Human-to-AI Handback State Machine                      | High         | Phase 2                  |
| **Escalation** | Chatwoot Agent Availability / Offline Detection         | High         | Phase 2                  |
| **Analytics**  | `unresolved_inquiry` Table & Triage UI                  | High         | Phase 2                  |
| **Analytics**  | Pre-Publication Golden Dataset Regression Runner        | Medium       | Phase 3                  |
| **Compliance** | Automated Data Retention & Deletion Cron Worker         | High         | Phase 3                  |
| **Ops**        | Dedicated Background Worker Container (`apps/worker`)   | High         | Phase 2                  |
| **Ops**        | Postgres + Qdrant Snapshot Sync Runbook                 | Medium       | Phase 3                  |

---

## Conclusion & Next Step

The architecture is sound and well-bounded, but requires the above **10 operational and functional remediations** to evolve from an initial grounded vertical slice into a commercially complete, multi-tenant customer AI operations platform.

All items have been cataloged with clear phase allocations without disrupting Phase 1 execution.
