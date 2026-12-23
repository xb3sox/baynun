# Baynun — Definition of Done (DoD)

> **Archived 2026-12-22 (#976).** Early draft of the done criteria. Replaced by [AGENTS.md](../../AGENTS.md) (workflow and done criteria), [QUALITY_GATES.md](../QUALITY_GATES.md) (gates) and [SECURITY.md](../../SECURITY.md).

Purpose: what "done" means for an issue. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review

---

## 1. Issue-Level Definition of Done

An issue or vertical slice is considered **Done** only when all of the following criteria are fulfilled and verified with evidence:

### 1.1 Code & Architecture

- [ ] Code is written exclusively within approved package boundaries.
- [ ] Follows existing TurboStarter naming conventions, imports, and functional style.
- [ ] Uses Zod schemas for all runtime input validations.
- [ ] Zero usage of `any`, unsafe type casts, or unhandled exceptions.
- [ ] No parallel foundational systems created (reuses Better Auth, TurboStarter billing, S3 storage).

### 1.2 Security & Tenant Isolation

- [ ] Every database query enforces active `workspace_id`.
- [ ] Vector queries include mandatory `workspace_id` payload pre-filters.
- [ ] Negative authorization tests confirm cross-workspace data access is rejected.
- [ ] Zero exposed credentials or internal IDs in frontend/widget bundles.

### 1.3 Quality & Tests

- [ ] `pnpm format` passes with zero formatting errors.
- [ ] `pnpm lint` passes with zero warnings or errors.
- [ ] `pnpm test` passes 100% of unit and integration tests.
- [ ] `pnpm build` succeeds cleanly.
- [ ] RAG evaluation tests meet grounding and refusal thresholds where applicable.

### 1.4 Documentation & Evidence

- [ ] Issue plan (`docs/plans/issue-<NUMBER>.md`) is updated with actual execution evidence.
- [ ] Public API endpoints documented in `docs/API.md`.
- [ ] Changes recorded in `CHANGELOG.md` and status reflected in `ROADMAP.md`.
- [ ] Independent reviewer roles (Architect, Security, QA) have evaluated the diff and approved without blocking findings.
