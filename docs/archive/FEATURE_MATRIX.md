# Baynun — Feature Matrix & Scope Allocation

> **Archived 2026-12-22 (#976).** Phase 0/1 planning of scope by phase. Replaced by [PRD.md](../../PRD.md), [DESIGN.md](../DESIGN.md) and the GitHub Project board (priority and status).

Purpose: what the base provides vs what Baynun builds, by phase. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review

---

## 1. Feature Origin & Monorepo Ownership

| Domain & Feature Capability        |         Handled by TurboStarter Core         |        Baynun Extension Responsibility         | MVP Phase |
| :--------------------------------- | :------------------------------------------: | :--------------------------------------------: | :-------: |
| **User Authentication & Accounts** |       Better Auth (`@workspace/auth`)        |              None (Direct Reuse)               |  Phase 1  |
| **Workspace Tenancy & Invites**    |      Organizations (`@workspace/auth`)       |              None (Direct Reuse)               |  Phase 1  |
| **RBAC & Authorization**           |   Roles & Access Control (`packages/auth`)   | Custom Agent Statements (`agent`, `knowledge`) |  Phase 1  |
| **S3 Storage Strategy**            |      S3 Provider (`@workspace/storage`)      |           Workspace Path Namespacing           |  Phase 1  |
| **Transactional Email**            |   Nodemailer / Resend (`@workspace/email`)   |          Escalation & Alert Templates          |  Phase 2  |
| **Subscription Billing**           | Multi-Provider Engine (`@workspace/billing`) |          Entitlement & Quota Enforcer          |  Phase 2  |
| **Feature Flags**                  |       OpenFeature (`@workspace/flags`)       | Flag definitions for experimental AI features  |  Phase 2  |
| **Analytics & Telemetry**          |    PostHog / GA (`@workspace/analytics`)     |       Custom Baynun Conversation Events        |  Phase 2  |
| **UI Primitives & Theme**          |      Tailwind v4 (`@workspace/ui-web`)       |       Agent Studio Pages & Chat Widgets        |  Phase 1  |
| **Document Ingestion (PDF)**       |                     None                     |       PDF Extraction & Semantic Chunking       |  Phase 1  |
| **Hybrid Vector Retrieval**        |                     None                     |     pgvector + Postgres FTS Adapter + RRF      |  Phase 1  |
| **Grounded Streaming Chat**        |          None (Basic AI demo only)           |    Citations, Refusal Protocol, Guardrails     |  Phase 1  |
| **Testing Playground**             |                     None                     |          Side-by-side Chunk Inspector          |  Phase 1  |
| **Embeddable Website Widget**      |                     None                     |         Async script + Shadow DOM chat         |  Phase 2  |
| **Website Crawler**                |                     None                     |     SSRF-safe Web Crawler with robots.txt      |  Phase 2  |
| **Chatwoot Escalation**            |                     None                     |        REST API & Inbound Webhook Sync         |  Phase 2  |
| **Lead & Feedback Collection**     |                     None                     |       In-chat forms & sentiment scoring        |  Phase 2  |
| **Unresolved Triage Queue**        |                     None                     |     Grounding gap detector & Q&A generator     |  Phase 2  |

---

## 2. MVP vs Post-MVP Functional Matrix

| Feature Area             | Phase 1: Secure Vertical Slice |       Phase 2: MVP Platform       | Phase 3: Staging Hardening  |   Phase 4: Enterprise Scale    |
| :----------------------- | :----------------------------: | :-------------------------------: | :-------------------------: | :----------------------------: |
| **Knowledge Formats**    |           PDF, Text            |    DOCX, PPTX, XLSX, Q&A, URLs    |  Docling Container Parser   | Enterprise Notion/Google Drive |
| **Deployment Channels**  |      Internal Playground       |  Embeddable Widget, Hosted Chat   |       Public REST API       |       Mobile SDK / Slack       |
| **Retrieval Strategy**   |      Dense Vector Search       |    Hybrid (Dense + BM25) + RRF    |  Automated RAG Triad Evals  |    Multi-Lingual Re-ranking    |
| **Escalation**           |         Mock Handover          |  Chatwoot CE Bidirectional Sync   |   SLA Escalation Routing    | Multi-Desk (Zendesk, Intercom) |
| **Observability**        |       Basic Console Logs       |    Token & Cost Tracking Table    |    OpenTelemetry Traces     |   Advanced Custom Dashboards   |
| **Audit Logging**        |              None              |       High-Risk Action Logs       | Tamper-Evident Audit Ledger |       SIEM Log Streaming       |
| **Security & Isolation** |   Server-side Tenant Guards    | Domain Allowlist, HMAC Visitor ID |  Rate Limiting Middleware   |  SOC 2 / GDPR Evidence Export  |
