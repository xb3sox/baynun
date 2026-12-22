# Baynun — Verification & Evidence Protocol

> **Archived 2026-12-22 (#976).** Early draft of the evidence rules. Replaced by [AGENTS.md](../../AGENTS.md) (workflow, evidence and retries), [QUALITY_GATES.md](../QUALITY_GATES.md) (gates) and [SECURITY.md](../../SECURITY.md).

Purpose: evidence rules for claiming work is done. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review

---

## 1. Evidence-Based Verification Standard

In Baynun engineering, **assertions without fresh execution evidence are rejected**.

### Verification Rules

1. **Mock Tests Do Not Prove Live Integrations:** A passing test that mocks Chatwoot or Qdrant proves internal contract adherence, not third-party runtime stability.
2. **Implementation != Verification:** Writing code or creating schema tables is incomplete until verified by executed tests and database queries.
3. **No Blanket Suppressions:** Suppressing linter warnings (`eslint-disable`), deleting failing tests, or relaxing test thresholds to force a pass is strictly prohibited.
4. **Fresh Evidence Required:** Any code change invalidates previous verification; affected tests must be re-run and outputs re-recorded.

---

## 2. Evidence Logging Matrix

Every issue pull request must include an Evidence Matrix in `docs/plans/issue-<NUMBER>.md`:

| Requirement ID | Revision             | Environment | Configuration | Method      | Expected Result               | Actual Result        | Evidence Location         | Status |
| :------------- | :------------------- | :---------- | :------------ | :---------- | :---------------------------- | :------------------- | :------------------------ | :----- |
| `REQ-AGENT-01` | `git rev-parse HEAD` | Local Test  | Node 24.x     | `pnpm test` | Agent draft creation persists | 201 Created returned | `tests/api/agent.test.ts` | PASS   |

---

## 3. The 3-Attempt Repair Rule Protocol

When an automated check, build, or test fails during implementation:

1. **Attempt 1:** Diagnose the exact error line. Formulate the smallest minimal fix addressing the root cause. Re-run check.
2. **Attempt 2:** If failure persists, re-read surrounding code and imported types. Adjust implementation. Re-run check.
3. **Attempt 3:** If still failing, verify environment assumptions and dependencies. Make the final targeted fix.
4. **Halt & Block:** If the check fails a third time:
   - **Immediately halt code edits.**
   - Change task status to `BLOCKED`.
   - Log exact terminal command and error output.
   - List the 3 attempted fixes and explain why each failed.
   - Present diagnosis and request human review.
