# Changelog

All notable changes to the Baynun platform project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Planning extension (docs only):** context-aware retrieval benchmark, adversarial security suite (injection, poisoned docs, cross-workspace, canary leakage), OpenTelemetry span spec, permission-gated MCP boundary, deferral of Agentic RAG / GraphRAG / A2A.
- Full-product gap analysis (`docs/reports/COMPLETE_PRODUCT_GAP_ANALYSIS.md`) and proposed landing/marketing plan (`docs/LANDING_PAGE_AND_MARKETING.md`).
- `DATA_MODEL.md` (proposed): `unresolved_inquiry` table; `agent.branding`, `agent.suggested_prompts`; `data_source` embedding/sync columns; lead indexes.

### Changed

- Removed unverified compliance/certification claims from marketing plan; pricing marked provisional.
- TTFT target aligned to 800ms p95 in `PRD.md`; default model `gpt-4o-mini` to fit per-turn cost gate; "Phase 5" replaced with "Unscheduled (post-Phase 4)".
- Phase 1 Issues 6/8/11: vector purge on re-index, multi-turn query rewrite with latency budget, widget reconnect behavior.
- Retrieval benchmark baselines changed from assumed values to measured (TBD).

- **Phase 0 Extension & Independent Multi-Aspect Review:**
  - Independent system review completed across 7 dimensions (Architecture, Security, Schema, RAG Grounding, Licensing, Phase 1 Feasibility, Quality Gates); verdict: **APPROVED WITH CONDITIONS**.
  - All review findings incorporated and remediated across documentation:
    - Added foreign key indexes and query join rules on high-volume child tables in `DATA_MODEL.md`.
    - Added socket-level IP pinning to crawler specifications in `THREAT_MODEL.md` to prevent DNS rebinding TOCTOU attacks.
    - Calibrated dense cosine similarity vs. RRF score thresholding rule in `ARCHITECTURE.md` and `docs/plans/PHASE_1_PLAN.md`.
    - Defined product-owned adapter contracts for all 8 interfaces (`docs/CONTRACTS.md`) with deterministic `onFinish` metrics callback.
    - Added ADR-008 (Background Ingestion Queue) and ADR-009 (Langfuse AI Observability) in `docs/decisions/`.
    - Expanded Phase 1 plan into a 13-issue dependency-aware sequence in `docs/plans/PHASE_1_PLAN.md`.
- **Phase 0 Audit & Planning Foundation:**
  - Full TurboStarter Core capability mapping and repository assessment (`docs/reports/REPOSITORY_ASSESSMENT.md`).
  - Architecture Decision Records (ADR-001 through ADR-007) in `docs/decisions/`.
  - Comprehensive requirements, system architecture, data model, and security policies (`PRD.md`, `ARCHITECTURE.md`, `DATA_MODEL.md`, `SECURITY.md`, `THREAT_MODEL.md`).
  - Quality gates, verification standards, and testing strategy (`TESTING.md`, `docs/QUALITY_GATES.md`, `docs/VERIFICATION.md`, `docs/DEFINITION_OF_DONE.md`).
  - License review and dependency audit covering TurboStarter EULA and third-party packages (`docs/DEPENDENCY_AND_LICENSE_REVIEW.md`).
  - Privacy lifecycle and legal readiness documentation for GDPR and Saudi PDPL (`docs/PRIVACY_AND_DATA_LIFECYCLE.md`).
  - Operational runbooks, deployment guides, and backup/restore specifications (`docs/OPERATIONS.md`, `docs/DEPLOYMENT.md`, `docs/BACKUP_AND_RESTORE.md`).
  - Brand architecture, typography, and design tokens (`docs/BRAND.md`).
