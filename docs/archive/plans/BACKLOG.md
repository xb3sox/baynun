# Baynun — Phase 2–4 & Cross-Cutting Backlog

> **Archived 2026-12-22 (#976).** Proposed phase 2–4 backlog. Replaced by the GitHub Project board (priority and status).

Purpose: proposed phase 2–4 backlog (the board is the live list). Last reviewed: 2026-12-15.

**Status:** PROPOSED (planning only). Phase 1 specs live in [PHASE_1_PLAN.md](./PHASE_1_PLAN.md) (`P1-01`…`P1-13`).
**Format per issue:** `ID | Title | Labels | Milestone | Depends | Scope | Acceptance (measurable) | Approval`.
Every issue also inherits [DEFINITION_OF_DONE.md](../DEFINITION_OF_DONE.md) and [QUALITY_GATES.md](../../QUALITY_GATES.md). Unless stated: tenant-scoped, audit-logged for privileged ops, negative-authorization test required.

## Milestones & Labels

- Milestones: `M1 Phase 1 Vertical Slice`, `M2 MVP Platform`, `M3 Staging Hardening`, `M4 Enterprise`, `M5 Marketing Site`.
- Labels: `phase:1..4`, `area:{rag,widget,escalation,billing,security,privacy,ops,marketing,analytics,agent-studio,i18n}`, `type:{feature,test,docs,infra}`, `risk:{high,med,low}`, `needs-human-approval`, `blocked`.

---

## Phase 2 — MVP Platform (`M2`)

| ID    | Title                                                    | Depends | Scope                                                                                 | Acceptance                                                                   | Approval                   |
| ----- | -------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------- |
| P2-01 | Multi-format ingestion (TXT, MD, structured Q&A)         | P1-06   | New `IDocumentParser` impls; Q&A source type                                          | Each format indexes; re-index leaves 0 stale vectors                         | Routine                    |
| P2-02 | Tabular ingestion (CSV/XLSX/JSON)                        | P2-01   | Row-aware chunking with header context                                                | Table question answered with correct cell cited in eval set                  | Routine                    |
| P2-03 | Safe website crawler                                     | P1-06   | Same-domain crawl, depth 2, 50 pages, socket-level IP pinning                         | 0 requests to private/metadata IPs in probe suite; DNS-rebinding test passes | **Human (security)**       |
| P2-04 | Scheduled re-sync & stale-content purge                  | P2-03   | `sync_schedule`, change detection by hash, atomic purge                               | Updated page replaces old chunks; deleted page leaves 0 vectors              | Routine                    |
| P2-05 | Embedding-model migration tool                           | P1-06   | Track `embedding_model/dimensions`; re-embed into new collection; swap                | Zero-downtime swap on fixture; mixed-dimension upsert rejected               | Human (data migration)     |
| P2-06 | Dedicated ingestion worker (`apps/worker`)               | P1-06   | Move parsing/embedding out of web process; CPU/RAM limits                             | 50MB PDF parsed without web-process memory growth; failed job retried ≤3     | Human (new service)        |
| P2-07 | Embeddable widget production bundle + domain allowlist   | P1-11   | Loader, origin check, CSP-safe                                                        | Loader < 20KB gzip; disallowed origin → 403                                  | Routine                    |
| P2-08 | Widget branding, starter prompts, offline/reconnect      | P2-07   | `agent.branding`, `suggested_prompts`, `Last-Event-ID` resume                         | Axe: 0 serious issues; reconnect resumes stream in e2e                       | Routine                    |
| P2-09 | Hosted chat page `/chat/[slug]` (+ custom domain design) | P2-07   | Public page; custom domain behind ADR                                                 | Page passes WCAG 2.2 AA scan; unknown slug → 404                             | Routine                    |
| P2-10 | Chatwoot escalation adapter & two-way sync               | P1-13   | Create conv, history as private note, webhooks, dedupe, reconcile                     | Duplicate webhook ignored; human reply appears in widget < 3s                | **Human (live sync)**      |
| P2-11 | Handback state machine & availability check              | P2-10   | `active→escalated→resolved→active`; check inbox availability before promising a human | Offline team → ticket/lead form instead of false promise                     | Routine                    |
| P2-12 | Email fallback notifications                             | P2-10   | Email visitor on human reply if session closed                                        | Email sent once per reply; unsubscribe honored                               | Routine                    |
| P2-13 | Visitor attachments (images)                             | P2-10   | Upload limits, MIME sniffing, optional vision                                         | Executable/oversize rejected; image reaches Chatwoot                         | Human (new upload surface) |
| P2-14 | Lead capture & thumbs feedback                           | P1-11   | `lead`, `feedback` endpoints and UI                                                   | PII not in traces; feedback attributed to message                            | Routine                    |
| P2-15 | Unresolved-inquiry triage + one-click add-to-knowledge   | P1-09   | `unresolved_inquiry`, grouping, Q&A creation                                          | Refusal creates/increments record; adding Q&A makes next ask answerable      | Routine                    |
| P2-16 | Business hours & prompt variables                        | P1-08   | Timezone schedule; `{company_name}` etc.                                              | Out-of-hours message shown; unknown variable rejected at publish             | Routine                    |
| P2-17 | Entitlements matrix & quota enforcement                  | P1-10   | Plan→limits map in `@workspace/billing`; hard stop with graceful notice               | Over-quota chat refused with notice; limits per plan tested                  | **Human (pricing)**        |
| P2-18 | Onboarding wizard                                        | P1-11   | Upload→persona→test, time-to-first-answer                                             | Median time-to-first-answer measured in usability test                       | Routine                    |
| P2-19 | Operational analytics dashboard                          | P1-10   | Resolution, escalation, latency, cost per agent                                       | Numbers reconcile with `ai_cost_event` within 1%                             | Routine                    |
| P2-20 | Controlled MCP tool framework                            | P1-03   | Owner-only `agent:tools`, Zod schemas, sandbox, HITL for mutations                    | Unapproved tool call blocked; mutation needs approval in test                | **Human (security)**       |
| P2-21 | Simple HTTP actions (no-code)                            | P2-20   | Allowlisted URL templates, secrets vault, SSRF guard                                  | Request to non-allowlisted host blocked                                      | **Human (security)**       |
| P2-22 | Release workflow & regression runner                     | P1-12   | Golden-set run gates publish; diff vs previous release                                | Publish blocked when grounding < 0.95 on golden set                          | Routine                    |

## Phase 3 — Staging Hardening (`M3`)

| ID    | Title                                                                                                                                | Depends | Scope                                                           | Acceptance                                                      | Approval               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ | ------- | --------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------- |
| P3-01 | Docling parsing service                                                                                                              | P2-06   | `docling-serve` container behind `IDocumentParser`              | Table fixtures extract with page refs; resource limits enforced | Human (new service)    |
| P3-02 | Ragas benchmark reports in CI                                                                                                        | P1-12   | Scheduled eval, markdown report, trend                          | Report generated; regression fails CI                           | Routine                |
| P3-03 | Tamper-evident audit log                                                                                                             | P1-01   | Hash-chained `audit_event`, privileged ops                      | Chain verification detects edited row                           | Routine                |
| P3-04 | Rate limiting & abuse controls                                                                                                       | P2-07   | Per-IP/session/workspace, spend caps                            | 429 + `Retry-After`; cap halts spend in test                    | Routine                |
| P3-05 | Langfuse self-hosted + OTEL collector                                                                                                | P1-10   | Containers, retention, PII redaction verified                   | 0 unmasked PII in exported spans                                | Human (infra)          |
| P3-06 | Backup/restore drill (Postgres/pgvector + S3; Qdrant deferred, [ADR-004](../../decisions/ADR-004-vector-retrieval-hybrid-search.md)) | P2-06   | Postgres (incl. embeddings) + S3 snapshots; documented RPO/RTO  | Restore drill passes with 0 orphan/missing vectors              | Human (infra)          |
| P3-07 | Staging deployment & CI promotion                                                                                                    | P3-05   | Reproducible staging, smoke tests, rollback                     | Fresh deploy + rollback executed from runbook                   | **Human (deployment)** |
| P3-08 | Retention cron & tenant purge                                                                                                        | P3-06   | Per-workspace retention; purge across all stores                | Post-purge orphan check = 0 in all stores                       | **Human (privacy)**    |
| P3-09 | Load & failure testing                                                                                                               | P3-07   | SSE stress, provider outage, queue backlog                      | Gates in QUALITY_GATES hold at target load                      | Routine                |
| P3-10 | Accessibility & security audit pass                                                                                                  | P3-07   | Axe + manual keyboard/screen-reader; dependency/container scans | 0 critical findings open                                        | Human (sign-off)       |

## Phase 4 — Enterprise (`M4`)

| ID    | Title                                   | Depends | Scope                                             | Acceptance                                    | Approval             |
| ----- | --------------------------------------- | ------- | ------------------------------------------------- | --------------------------------------------- | -------------------- |
| P4-01 | Data export & deletion workflows        | P3-08   | Self-serve export; verified deletion              | Export complete; deletion receipt with checks | Human (legal)        |
| P4-02 | SAML/SSO hooks                          | P3-07   | Better Auth SSO plugin config                     | Test IdP login maps to workspace role         | Human (security)     |
| P4-03 | Custom roles & permission policies      | P2-20   | Role editor over RBAC statements                  | Negative tests per custom role                | Routine              |
| P4-04 | Multi-region storage/vector guidance    | P3-06   | Residency options, ADR                            | ADR approved; fixture region test             | Human (architecture) |
| P4-05 | Visual conversation designer            | P3-07   | Only if benchmarks justify; LangGraph per ADR-010 | Benchmark evidence attached to issue          | **Human (go/no-go)** |
| P4-06 | Social channels & voice                 | P3-07   | One channel at a time                             | Per-channel threat model first                | **Human (go/no-go)** |
| P4-07 | Agentic RAG / GraphRAG / A2A evaluation | P3-02   | Spike only; proceed if multi-hop failure > 20%    | Written decision with benchmark numbers       | **Human (go/no-go)** |

## Marketing Site (`M5`) — can run parallel to Phase 2

| ID    | Title                                            | Depends      | Scope                                              | Acceptance                                        | Approval            |
| ----- | ------------------------------------------------ | ------------ | -------------------------------------------------- | ------------------------------------------------- | ------------------- |
| MK-01 | Claims & legal review checklist                  | —            | Approve every privacy/compliance/pricing statement | Signed checklist; no unverified claim in copy     | **Human (legal)**   |
| MK-02 | Landing page rebuild (replace template sections) | MK-01        | Hero, pillars, proof, FAQ per LANDING_PAGE doc     | Lighthouse a11y ≥ 95; LCP < 2.5s                  | Routine             |
| MK-03 | Interactive grounded demo                        | P1-08        | Sandboxed demo agent on fixture docs, rate-limited | Citation drawer works; abuse caps in test         | Routine             |
| MK-04 | Pricing page wired to entitlements               | P2-17, MK-01 | Plans from billing config                          | Page values equal billing config (test)           | **Human (pricing)** |
| MK-05 | Trust/security page                              | MK-01        | Factual controls only                              | Each statement links to a doc or test             | Human (legal)       |
| MK-06 | SEO, JSON-LD, OG images                          | MK-02        | Metadata per locale                                | Valid structured data; sitemap generated          | Routine             |
| MK-07 | Arabic/RTL marketing + app shell                 | MK-02        | Translations, RTL layout, fonts                    | RTL visual regression passes                      | Routine             |
| MK-08 | Demo→signup activation                           | MK-03, P2-18 | Pre-staged agent in new workspace                  | Conversion funnel events tracked                  | Routine             |
| MK-09 | Docs/help site & changelog page                  | P2-07        | Embed guide, API docs                              | Embed guide followed end-to-end by a fresh tester | Routine             |

---

## Issue body template (used for all GitHub issues)

```
## Objective
## Scope / Exclusions
## Depends on
## Tenancy & Security notes
## Acceptance criteria (measurable)
## Tests
## Rollback
## Approval required
```
