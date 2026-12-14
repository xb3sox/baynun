# Wasil — Quality Gates & Verification Standards

**Version:** 1.1.0  
**Date:** 2026-12-05  
**Status:** Matches CI on `main` (issue #50). Each gate is **In CI** (with the workflow step), **Partial**, or **Planned** (with an issue link). Targets without a measurement are listed as targets, not as passed gates.

---

## 1. Quality Gates Overview

Every PR runs these gates in `.github/workflows/tests.yml`; a PR merges only when they pass:

```
┌──────────────┐   ┌──────────────┐   ┌──────────────┐   ┌──────────────┐   ┌──────────────┐   ┌──────────────┐
│ 0: Advisories│ ─►│ 1: Format    │ ─►│ 2: Lint      │ ─►│ 3: Typecheck │ ─►│ 4: Tests     │ ─►│ 5: Build web │
└──────────────┘   └──────────────┘   └──────────────┘   └──────────────┘   └──────────────┘   └──────────────┘
```

---

## 2. Gate Definitions & Commands

| Gate               | Command                                                                      | Standard                                                                          | Status / evidence                                                   |
| :----------------- | :--------------------------------------------------------------------------- | :-------------------------------------------------------------------------------- | :------------------------------------------------------------------ |
| 0. Advisories      | `pnpm audit:deps`                                                            | No new advisory above the gate's threshold (`tooling/scripts/src/audit-gate.mjs`) | In CI (`tests.yml`); weekly `pnpm audit --prod` in `advisories.yml` |
| 1. Format          | `pnpm format` (`oxfmt --check`)                                              | Zero formatting deviations                                                        | In CI                                                               |
| 2. Lint            | `pnpm lint` (`turbo build --filter=./packages/* && oxlint`), `pnpm lint:rtl` | Zero errors; no physical-direction classes                                        | In CI                                                               |
| 3. Typecheck       | `pnpm typecheck` (`turbo run typecheck`)                                     | Zero TypeScript errors in every package                                           | In CI                                                               |
| 4. Tests           | `pnpm test` (`turbo run test`, Vitest, real pgvector + S3 services)          | All unit and integration tests pass                                               | In CI                                                               |
| 5. Build           | `pnpm turbo build --filter=web`                                              | Web app builds; widget current; client JS within `perf-budgets.json` (§3.6)       | In CI                                                               |
| E2E                | Playwright (`.github/workflows/e2e-web.yml`)                                 | Browser journeys pass                                                             | In CI                                                               |
| Coverage threshold | —                                                                            | —                                                                                 | Planned: none configured (#49)                                      |

---

## 3. Runtime, AI & Operational Gates

### 3.1 Security & tenancy

| Gate                         | Status  | Evidence / gap                                                                                                                                                                         |
| :--------------------------- | :------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cross-tenant isolation tests | Partial | `packages/api/src/test/security-isolation.test.ts`, `hybrid-tenant-recall.test.ts`. Per-router matrix: #49                                                                             |
| Canary-token leak test       | Partial | One probe in `packages/api/src/modules/core/test/security-adversarial.test.ts`. The "0 leaks in 1,000 probes" target is planned: #49                                                   |
| Prompt-injection resistance  | Partial | Deny-list refusal + golden-set out-of-domain probes (`security-adversarial.test.ts`). Bypassable (audit BASE-28); stronger detection planned: #23                                      |
| Poisoned-document ingestion  | Planned | No ingestion scanning. #23                                                                                                                                                             |
| SSRF / egress                | In code | Private, loopback, link-local, metadata and reserved ranges blocked, socket-level IP pinning (`packages/api/src/modules/core/safe-http.ts`; SSRF case in `security-isolation.test.ts`) |
| Retrieved chunks delimited   | In code | `<context>` block in `packages/api/src/modules/chat/prompt-builder.ts`                                                                                                                 |

### 3.2 Citation & grounding

| Gate                                                 | Status  | Evidence / gap                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| :--------------------------------------------------- | :------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Refusal threshold                                    | In code | A turn is refused when no retrieved chunk reaches dense cosine **0.25** (`DEFAULT_CALIBRATED_THRESHOLD`, `packages/api/src/modules/retrieval/retrieval-service.ts`). Chosen on the Arabic set (`docs/fixtures/README.md`): 0.25 keeps unanswerable false positives at 0% (Arabic) / 7% (English v0) with the offline embedder; 0.65 would refuse every Arabic and most English answerable questions. Recalibrate with the production embedding model (#136). |
| Release regression gate                              | Partial | Publishing a release fails below grounding 0.95 (`packages/api/src/modules/agents/router.ts`). The score comes from a lexical-overlap evaluator, not an LLM judge (`packages/api/src/modules/evaluations/ragas-evaluator.ts`); LLM judge planned: #23 (audit BASE-28)                                                                                                                                                                                        |
| Nightly benchmark                                    | In CI   | `.github/workflows/ragas-benchmark.yml` (daily cron), trend in `docs/fixtures/ragas-benchmark-trend.json`                                                                                                                                                                                                                                                                                                                                                    |
| Arabic retrieval gate                                | In CI   | `packages/api/src/test/arabic-retrieval-eval.test.ts` fails if recall@5 or MRR on `golden-set-ar-v1` drops below the floors in `docs/fixtures/README.md`, or if the English golden set regresses                                                                                                                                                                                                                                                             |
| Citation validity (100%), 0 hallucinated citations   | Planned | Target only; not measured. #42                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Context-aware chunking (≥ 15% NDCG@10, p95 < 200 ms) | Planned | Target for any future chunking change; not measured                                                                                                                                                                                                                                                                                                                                                                                                          |

### 3.3 Latency, reliability and cost targets

These are **targets**, not measured gates. They need a staging host and a load test (#142, #134, #135).

| Target                                         | Value      |
| :--------------------------------------------- | :--------- |
| Time to first token (p95)                      | < 800 ms   |
| Vector retrieval (p95, tenant-filtered hybrid) | < 150 ms   |
| 20-page PDF ingestion (p95)                    | < 3,000 ms |
| Total turn (p95)                               | < 3,500 ms |
| Dropped SSE connections                        | < 0.1%     |
| PDF ingestion error rate                       | < 1.0%     |
| Average cost per turn                          | < $0.015   |

### 3.4 Limits enforced in code

| Limit                | Value                                                    | Evidence                                         |
| :------------------- | :------------------------------------------------------- | :----------------------------------------------- |
| Public prompt budget | 4,096 tokens                                             | `packages/api/src/modules/chat/prompt-budget.ts` |
| Completion cap       | Agent `maxTokens`, default 1,000                         | `packages/api/src/modules/chat/service.ts`       |
| Workspace AI spend   | Monthly cap per workspace                                | `packages/api/src/modules/abuse/service.ts`      |
| Traces               | OpenTelemetry spans, batched OTLP export when configured | `packages/api/src/lib/otel.ts`                   |
| PII in traces        | Planned: no PII masking of spans yet. #23                |                                                  |

### 3.5 UX gates (#357)

Run inside the E2E route matrix (`apps/web/e2e/routes.ts`,
`helpers/a11y.ts`: every route × ar/en × light/dark × 375/1440) in
`e2e-web.yml`. Command: `pnpm --filter web exec playwright test e2e/specs/a11y.spec.ts e2e/specs/a11y.authenticated.spec.ts`.

| Gate                | Threshold                                                                                                                                                                                               | Status              |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------ |
| Accessibility       | axe WCAG 2.2 A/AA: 0 violations (any impact)                                                                                                                                                            | In CI (#96)         |
| Target size         | 0 targets < 24 px (axe `target-size`, WCAG 2.5.8)                                                                                                                                                       | In CI (part of axe) |
| Layout              | 0 horizontal overflow at 375 and 1440                                                                                                                                                                   | In CI               |
| Locale              | `lang` and `dir` match the locale; theme class matches                                                                                                                                                  | In CI               |
| i18n                | 0 Latin UI words on `/ar` pages outside the allow-list (brand, file formats, key names)                                                                                                                 | In CI (all routes)  |
| Reduced motion      | landing (ar, en): 0 transform animations under `prefers-reduced-motion: reduce`                                                                                                                         | In CI               |
| Visual regression   | 12 key screens × ar/en × light/dark × 390/1440 (`e2e/specs/visual*.spec.ts`, Chrome): 0 differing pixels (per-pixel colour `threshold` 0.02); dates, relative times, footer year and app version masked | In CI               |
| Token drift         | no new off-token colours, radii or font sizes per route                                                                                                                                                 | Planned (#357)      |
| 320 px / 200 % zoom | reflow with no clipping                                                                                                                                                                                 | Planned (#357)      |
| Performance         | LCP ≤ 2.5 s, CLS ≤ 0.1, INP ≤ 200 ms (mobile)                                                                                                                                                           | Partial (#97), §3.6 |

Visual baselines live in `apps/web/e2e/__screenshots__/` and come from CI (Chrome on Linux, `ubuntu-24.04`): add the `update-visual-baselines` label to a PR and `visual-baselines.yml` renders them read-only, checks they are stable, and commits the changed PNGs to the branch. Retrigger CI after that commit (a bot push starts no workflow) and review the PNG diff. Change them only in an owner-approved PR. The Founding-50 block on `/pricing` closes on 2027-02-01 (`FOUNDING_OFFER.signBefore`): the `pricing-*` baselines must be regenerated then.

### 3.6 Performance budgets (#97)

**Client JS** (`pnpm --filter web build && pnpm --filter web perf:budget`, gzip,
after the build in `tests.yml`): limits in `apps/web/perf-budgets.json`.

| Budget                        | Limit  | Measured 2026-12-12 | Note                                 |
| :---------------------------- | :----- | :------------------ | :----------------------------------- |
| Shared root JS                | 190 KB | 173.9 KB            | Target                               |
| Root `[locale]` layout JS     | 182 KB | 177.7 KB            | Ratchet                              |
| Marketing home, route JS      | 120 KB | 100.3 KB            | Per-route increment                  |
| Marketing home, first load    | 458 KB | 451.9 KB            | Ratchet; target 120 KB not met (#97) |
| Marketing pricing, route JS   | 120 KB | 98.7 KB             | Per-route increment                  |
| Marketing pricing, first load | 455 KB | 450.3 KB            | Ratchet; target 120 KB not met (#97) |
| Widget (`public/widget.js`)   | 20 KB  | 14.8 KB             | Target                               |

A ratchet is the measured value plus about 1 %: it stops growth, and is
lowered as the bundle is trimmed. Raise it only with a reason in the PR.

**Lighthouse** (`.github/workflows/lighthouse.yml`, `apps/web/lighthouserc.json`):
default mobile emulation (simulated Slow 4G, 4× CPU), 3 runs per page, median.
LCP above 2.5 s fails the job on every page; CLS above 0.1 fails it on
`/pricing`. Where a page is not at target yet, the target only warns and a
ratchet fails the job:

| Page        | Fails above                 | Warns above (target) |
| :---------- | :-------------------------- | :------------------- |
| `/`, `/ar`  | CLS 0.25, TBT 2,000 ms      | CLS 0.1, TBT 200 ms  |
| `/pricing`  | CLS 0.1, TBT 2,000 ms       | TBT 200 ms           |
| Hosted chat | TBT 2,000 ms (CLS: no gate) | CLS 0.1, TBT 200 ms  |

TBT is the lab stand-in for INP. On CI it moves up to 2× between runs, so its
ratchet only catches large regressions; the client JS budgets above are the
fine-grained guard. The hosted chat CLS is 0 in some runs and 0.33 to 0.56 in
others, so it warns until the shift is fixed.

Baselines (median of 3 runs) from two CI runs on `ubuntu-latest` (PR #472) and
6 runs on a local production build. CLS depends on the fallback fonts and TBT
on the CPU, so the ratchets follow CI:

| Page                                           | LCP CI          | CLS CI   | TBT CI      | Local LCP / CLS / TBT     |
| :--------------------------------------------- | :-------------- | :------- | :---------- | :------------------------ |
| `/` (→ `/en`)                                  | 1,586, 1,281 ms | 0.225    | 406, 774 ms | 1,589 ms / 0 / 860 ms     |
| `/ar`                                          | 1,100, 1,432 ms | 0.206    | 305, 395 ms | 1,401 ms / 0.092 / 562 ms |
| `/pricing` (→ `/en/pricing`)                   | 958, 1,301 ms   | 0.005    | 270, 507 ms | 1,268 ms / 0 / 531 ms     |
| Hosted chat (`/chat/wasil-demo/support-guide`) | 1,255, 1,409 ms | 0, 0.556 | 613, 833 ms | 1,324 ms / 0.328 / 797 ms |

Known gaps: on `/` and `/ar` the largest shift is the hero figure when the web
fonts load (CI; locally the hero headline on `/ar`). On the hosted chat,
`<main>` is pushed down after first paint in some runs. The job summary lists
the largest shift per page.

---

## 4. Explicitly Deferred Capabilities (Post-Phase 1)

To protect delivery velocity, security, and simplicity, the following capabilities are explicitly deferred:

- **Agentic RAG, GraphRAG & A2A:** Deferred until empirical benchmark suites demonstrate necessity.
- **Visual State-Machine Workflows / Canvas Designer:** Deferred to Phase 4 (ADR-010).
- **Social & Messaging Channels (WhatsApp, Messenger, Telegram):** Deferred to Phase 3.
- **Outbound Campaigns & Proactive Triggers:** Deferred to Phase 4.
- **Voice, Speech-to-Text & Telephony (Twilio / WebRTC):** Unscheduled (post-Phase 4).
