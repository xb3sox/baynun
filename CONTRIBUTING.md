# Baynun — Engineering & Contribution Guide

Purpose: engineering and contribution guide. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review

---

## 1. Operating Rules & Engineering Principles

1. **Phase Gates:** Do not modify application runtime code, schemas, or dependencies without explicit human approval moving past Phase 0.
2. **Issue-Sized Vertical Slices:** Work is structured in small, independently reviewable, issue-sized increments. Each issue must include code, tests, documentation, and verification evidence.
3. **Never Rebuild Foundations:** Always leverage TurboStarter Core packages (`@workspace/auth`, `@workspace/db`, `@workspace/billing`, `@workspace/storage`, `@workspace/ui-web`).
4. **Evidence Before Assertions:** No task is marked "complete" or "passing" without fresh, executed command output.
5. **The 3-Attempt Rule:** Maximum 3 repair attempts for any single failure root cause before halting for human decision.

---

## 2. Review Roles & Separation of Concerns

To guarantee code quality and security, specialized review perspectives are applied to every pull request:

| Reviewer Role         | Primary Focus                                              | Key Verification Questions                                                                  |
| :-------------------- | :--------------------------------------------------------- | :------------------------------------------------------------------------------------------ |
| **Architect**         | Package boundaries, interfaces, ADR compliance             | Does this duplicate existing TurboStarter code? Is the adapter interface clean?             |
| **Security Reviewer** | Tenant isolation, authorization, secrets, input validation | Is `workspace_id` verified server-side? Can user A access user B's data? Is SSRF prevented? |
| **Database Reviewer** | Drizzle schema, indexes, migrations, foreign keys          | Are indexes composite on `(workspace_id, ...)`? Is `onDelete: "cascade"` set?               |
| **RAG Evaluator**     | Retrieval grounding, refusal behavior, citations           | Does the agent refuse ungrounded queries? Are chunk citations verified?                     |
| **QA Reviewer**       | Unit, integration, negative authorization, and E2E tests   | Are negative test cases covered? Does the 3-attempt rule apply?                             |

---

## 3. Git Workflow & Branching Strategy

1. **Short-Lived Branches:** Branch from `main` using naming convention:
   - `feature/issue-<number>-<slug>`
   - `fix/issue-<number>-<slug>`
2. **Issue Plan First:** Prior to code implementation, create `docs/plans/issue-<NUMBER>.md` detailing requirements, interfaces, tests, and rollback strategy.
3. **Commit Standards:** Strictly follow Conventional Commits:
   - `feat(agents): add release publishing endpoint`
   - `test(security): add cross-workspace negative authorization checks`
   - `fix(widget): prevent style leakage in shadow dom container`
4. **Pull Request Protocol:**
   - Draft PR opened for review.
   - All CI checks (lint, format, typecheck, tests) must pass.
   - Independent review findings reconciled.
   - **Never auto-merge:** Human review gate required for merging into `main`.

---

## 4. Local Development Commands

```bash
# First time: cp .env.example .env && cp apps/web/.env.example apps/web/.env.local
# Start local infrastructure (PostgreSQL, S3 storage + bucket, Mailpit), migrate and seed
pnpm services:setup

# Run database migrations only
pnpm with-env pnpm -F @workspace/db db:migrate

# Start monorepo development server
pnpm dev

# Run all unit and integration tests
pnpm test

# Run code linter and formatting checks
pnpm lint
pnpm format
```
