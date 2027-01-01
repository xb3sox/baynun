# Baynun — Quality Gates & Verification Standards

Purpose: CI gates and measured baselines. Last reviewed: 2026-12-23.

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

| Gate               | Command                                                                      | Standard                                                                          | Status / evidence                                                                       |
| :----------------- | :--------------------------------------------------------------------------- | :-------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------- |
| 0. Advisories      | `pnpm audit:deps`                                                            | No new advisory above the gate's threshold (`tooling/scripts/src/audit-gate.mjs`) | In CI (`tests.yml`); weekly `pnpm audit --prod` in `advisories.yml`                     |
| 1. Format          | `pnpm format` (`oxfmt --check`)                                              | Zero formatting deviations                                                        | In CI                                                                                   |
| 2. Lint            | `pnpm lint` (`turbo build --filter=./packages/* && oxlint`), `pnpm lint:rtl` | Zero errors; no physical-direction classes                                        | In CI                                                                                   |
| 3. Typecheck       | `pnpm typecheck` (`turbo run typecheck`)                                     | Zero TypeScript errors in every package                                           | In CI                                                                                   |
| 4. Tests           | `pnpm test` (`turbo run test`, Vitest, real pgvector + S3 services)          | All unit and integration tests pass                                               | In CI                                                                                   |
| 5. Build           | `pnpm turbo build --filter=web`                                              | Web app builds; widget current; client JS within `perf-budgets.json` (§3.6)       | In CI                                                                                   |
| E2E                | Playwright (`.github/workflows/e2e-web.yml`)                                 | Browser journeys pass                                                             | In CI                                                                                   |
| Coverage threshold | `pnpm test`                                                                  | `packages/api`: lines, statements and functions ≥ 80%, branches ≥ 70%             | In CI for `packages/api` only (`packages/api/vitest.config.ts`); no threshold elsewhere |

---

## 3. Runtime, AI & Operational Gates

### 3.1 Security & tenancy

| Gate                         | Status  | Evidence / gap                                                                                                                                                                           |
| :--------------------------- | :------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cross-tenant isolation tests | In CI   | Per-route matrix for `/api/organizations/:id`, billing and `/api/ai` (`packages/api/src/test/tenancy-matrix.test.ts`); also `security-isolation.test.ts`, `hybrid-tenant-recall.test.ts` |
| Canary-token leak test       | Partial | One probe in `packages/api/src/modules/core/test/security-adversarial.test.ts`. The "0 leaks in 1,000 probes" target is planned: #49                                                     |
| Prompt-injection resistance  | Partial | Deny-list refusal + golden-set out-of-domain probes (`security-adversarial.test.ts`). Bypassable (audit BASE-28); stronger detection planned: #23                                        |
| Poisoned-document ingestion  | Planned | No ingestion scanning. #23                                                                                                                                                               |
| SSRF / egress                | In code | Private, loopback, link-local, metadata and reserved ranges blocked, socket-level IP pinning (`packages/api/src/modules/core/safe-http.ts`; SSRF case in `security-isolation.test.ts`)   |
| Retrieved chunks delimited   | In code | `<context>` block in `packages/api/src/modules/chat/prompt-builder.ts`                                                                                                                   |

### 3.2 Citation & grounding

| Gate                                                             | Status         | Evidence / gap                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| :--------------------------------------------------------------- | :------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Refusal threshold                                                | In code        | A turn is refused when no retrieved chunk reaches dense cosine **0.25** (`DEFAULT_CALIBRATED_THRESHOLD`, `packages/api/src/modules/retrieval/retrieval-service.ts`). Chosen on the Arabic set (`docs/fixtures/README.md`): 0.25 keeps unanswerable false positives at 0% (Arabic) / 7% (English v0) with the offline embedder; 0.65 would refuse every Arabic and most English answerable questions. Recalibrate with the production embedding model (#136). |
| Release regression gate                                          | Partial        | Publishing a release fails below grounding 0.95 (`packages/api/src/modules/agents/router.ts`). The score comes from a lexical-overlap evaluator, not an LLM judge (`packages/api/src/modules/evaluations/ragas-evaluator.ts`); LLM judge planned: #23 (audit BASE-28)                                                                                                                                                                                        |
| Nightly benchmark                                                | In CI          | `.github/workflows/ragas-benchmark.yml` (daily cron), trend in `docs/fixtures/ragas-benchmark-trend.json`                                                                                                                                                                                                                                                                                                                                                    |
| Arabic retrieval gate                                            | In CI          | `packages/api/src/test/arabic-retrieval-eval.test.ts` fails if recall@5 or MRR on `golden-set-ar-v1` drops below the floors in `docs/fixtures/README.md`, or if the English golden set regresses                                                                                                                                                                                                                                                             |
| Citation validity (100%), 0 hallucinated citations               | Planned        | Target only; not measured. #42                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Chunk context: title and heading embedded with each chunk (#623) | Off by default | `KNOWLEDGE_CHUNK_CONTEXT=true` turns it on. Bar to keep it on: dialect-set grounding up at least 3 points overall and no slice down more than 2 (`packages/api/src/modules/evaluations/chunk-context-eval.ts`)                                                                                                                                                                                                                                               |

### 3.3 Latency, reliability and cost targets

These are **targets**, not measured gates. They need a staging host and a load test (#142, #134, #135).

| Target                                         | Value                                |
| :--------------------------------------------- | :----------------------------------- |
| Time to first token (p95)                      | ≤ 1,500 ms (live evals gate, §3.3.1) |
| Vector retrieval (p95, tenant-filtered hybrid) | < 150 ms                             |
| 20-page PDF ingestion (p95)                    | < 3,000 ms                           |
| Total turn (p95)                               | < 3,500 ms                           |
| Dropped SSE connections                        | < 0.1%                               |
| PDF ingestion error rate                       | < 1.0%                               |
| Average cost per turn                          | < $0.015                             |

### 3.3.1 Reply budget per step (#617)

Every reply emits a `chat.budget` trace span: time to first token (from turn start), total time, and per-step `durationMs`, tokens and `costUsd` for `rewrite`, `retrieve` (embedding), `rerank`, `generate` and `checks` (`packages/api/src/modules/chat/reply-budget.ts`).

**Where the time goes** (live run 50575222795, gpt-4o-mini, before the change below): retrieval plus the model's first token is about 500 ms (ragas suite, p50 496 ms, mostly no rewrite); every follow-up paid a serial rewrite of about 550 ms on top (sessions suite, p50 ~1,050 ms), and Arabizi or dialect first turns a first-turn rewrite (arabic suite, p95 1,526 ms).

**Default pipeline since #617:** the visitor's own words are searched while the rewrite runs, and every rewritten query equal to them reuses that search (first-turn rewrites always keep the original first; an unchanged, failed or timed-out follow-up rewrite returns it). A first-turn search of the visitor's own words that already clears the grounding bar drops the first-turn rewrite (not for a multi-part message). A follow-up that needs rewriting also has its contextual query (the visitor's previous message before it) searched meanwhile: a rewrite that times out or fails falls back to it with no further wait. A self-contained follow-up (no reference, ordinal or choice word, attached pronoun or "the procedure"-style back-reference, no elliptical opener, at least 4 words, no question in the assistant's last turn, nothing the first-turn rewrite would restate) skips the rewrite call. A follow-up rewrite cut off at its 300-token cap falls back to the visitor's words, and contact memory loads in parallel. What the model sees is unchanged; a follow-up whose rewrite differs pays one extra embedding (metered). `src/test/reply-budget.test.ts` fails if either overlap or skip is lost (simulated 600 ms rewrite and search). Step durations can now overlap (the reused search runs during the rewrite), so `rewrite` + `retrieve` can exceed the critical path; time to first token is the end-to-end figure. A discarded original search that settles after the reply is billed in `ai_cost_event` but absent from `chat.budget`, as for rewritten parts (#852).

| Optional step                 | Timeout   | Fallback                                  |
| :---------------------------- | :-------- | :---------------------------------------- |
| Query rewrite (first turn)    | 800 ms    | The visitor's own message                 |
| Query rewrite (Arabizi, #933) | 2,000 ms  | The visitor's own message                 |
| Query rewrite (follow-up)     | 1,200 ms  | The contextual query (searched meanwhile) |
| Retrieval of a reworded part  | 1,500 ms  | That part is dropped                      |
| Rerank                        | 1,500 ms  | Vector-score order                        |
| Query embedding (#982)        | 3,000 ms  | Full-text search alone (one quick retry)  |
| Cascade (cheap model)         | 15,000 ms | The strong model answers                  |
| Reply checks                  | none      | Deterministic, no network call            |

| Budget (p95)                     | Fake providers (CI gate)       | Real providers                                                                                                                                                                                       |
| :------------------------------- | :----------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Time to first token (turn start) | 1,500 ms (measured 304-360 ms) | ≤ 1,500 ms: a margin for run-to-run variance over the measured all-replies p95 of 1,233 ms ([run 50636171998](https://github.com/xb3sox/baynun/actions/runs/50636171998)), owner decision 2026-12-20 |
| Cost per reply                   | $0.00002 (measured $0.000011)  | ≤ $0.015 (measured p95 $0.00031, same run)                                                                                                                                                           |

`src/test/reply-budget.test.ts` fails when 10 fake-provider replies exceed the CI budget. On real providers, `eval:replies` (`REPLY_BUDGET` in `packages/api/src/modules/evaluations/reply-metrics.ts`) fails the capped `live_evals` job when all replies, pooled, exceed the real-provider budget ([decision](https://github.com/xb3sox/baynun/issues/617#issuecomment-7888399152)).

### 3.4 Limits enforced in code

| Limit                | Value                                                                                                                                       | Evidence                                                  |
| :------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------- |
| Public prompt budget | 4,096 tokens                                                                                                                                | `packages/api/src/modules/chat/prompt-budget.ts`          |
| Completion cap       | Agent `maxTokens`, default 1,000                                                                                                            | `packages/api/src/modules/chat/service.ts`                |
| Workspace AI spend   | Monthly cap per workspace                                                                                                                   | `packages/api/src/modules/abuse/service.ts`               |
| Traces               | OpenTelemetry spans, batched OTLP export when configured                                                                                    | `packages/api/src/lib/otel.ts`                            |
| PII in traces        | Partial: emails, card numbers, some phone formats, `sk-` keys and `Bearer` tokens are replaced by regex; names and other PII are not masked | `packages/api/src/modules/core/adapters/trace-adapter.ts` |

### 3.5 UX gates (#357)

Run inside the E2E route matrix (`apps/web/e2e/routes.ts`; checks in
`helpers/a11y.ts` and `helpers/ux-gates.ts`) in `e2e-web.yml`, on every pull
request (Chrome) and on `main` (Chrome, Firefox, Safari). Every public and
dashboard route is checked; a failing route fails the job.

Command (app running, or let Playwright start it):
`pnpm with-env pnpm --filter web exec playwright test e2e/specs/a11y.spec.ts e2e/specs/a11y.authenticated.spec.ts`

| Gate              | Threshold                                                                                                                                            | Where                                      | Status              |
| :---------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------- | :------------------ |
| Accessibility     | axe WCAG 2.2 A/AA: 0 violations of any impact (stricter than 0 critical / 0 serious)                                                                 | matrix: ar/en × light/dark × 375/1440      | In CI (#96)         |
| Target size       | 0 targets < 24 px (axe `target-size`, WCAG 2.5.8)                                                                                                    | matrix                                     | In CI (part of axe) |
| Layout            | 0 horizontal overflow                                                                                                                                | matrix                                     | In CI               |
| Reflow            | 0 horizontal scroll and 0 text cut off at the viewport edge at 320 px (WCAG 1.4.10) and at 200 % zoom (640 × 450 CSS px, 1.4.4)                      | ar/en × {320, zoom200}                     | In CI               |
| Locale            | `lang` and `dir` match the locale; theme class matches                                                                                               | matrix                                     | In CI               |
| i18n              | 0 Latin UI words on `/ar` outside the allow-list (`ARABIC_LATIN_ALLOWED`: brand, file formats, key names)                                            | matrix, ar                                 | In CI               |
| Reduced motion    | 0 transform / translate / scale / rotate animations under `prefers-reduced-motion: reduce`, after scrolling every scene into view                    | ar/en × {320, 1440}, every route           | In CI               |
| Token drift       | 0 colours, corner radii or font sizes outside the design tokens beyond the route's committed baseline (`e2e/token-baselines/`)                       | matrix, Chromium                           | In CI               |
| Visual regression | 12 key screens × ar/en × light/dark × 390/1440: 0 differing pixels (per-pixel colour `threshold` 0.02); dates, relative times and footer year masked | `e2e/specs/visual*.spec.ts`, Chrome (#389) | In CI               |
| Performance       | LCP ≤ 2.5 s, CLS ≤ 0.1, INP ≤ 200 ms (mobile)                                                                                                        | Lighthouse                                 | Partial (#97), §3.6 |

**Token drift baseline.** A value counts as on-token when a CSS custom
property on the page resolves to it (in the current theme); square, pill and
circle corners are ignored. Each route's off-token values today are the
baseline, so only new ones fail. Routes marked `skipTokens` in
`apps/web/e2e/routes.ts` have no baseline yet and are skipped. Recording adds to the files (a late-loading
section is in one run and not the next), so record two or three times; delete
a file to start it over. Refresh after an intended design change, in an
owner-approved PR:
`E2E_UPDATE_TOKENS=1 pnpm with-env pnpm --filter web exec playwright test e2e/specs/a11y.spec.ts e2e/specs/a11y.authenticated.spec.ts --project='chrome*' -g "routes fit"`

Visual baselines live in `apps/web/e2e/__screenshots__/` and come from CI (Chrome on Linux, `ubuntu-24.04`): add the `update-visual-baselines` label to a PR and `visual-baselines.yml` renders them read-only, checks they are stable, and commits the changed PNGs to the branch. Retrigger CI after that commit (a bot push starts no workflow) and review the PNG diff. Change them only in an owner-approved PR. The Founding-50 block on `/pricing` closes on 2027-02-01 (`FOUNDING_OFFER.signBefore`): the `pricing-*` baselines must be regenerated then.

### 3.6 Performance budgets (#97)

**Client JS** (`pnpm --filter web build && pnpm --filter web perf:budget`, gzip,
after the build in `tests.yml`): limits in `apps/web/perf-budgets.json`.

| Budget                        | Limit  | Measured 2026-12-14 | Note            |
| :---------------------------- | :----- | :------------------ | :-------------- |
| Shared root JS                | 190 KB | 173.9 KB            | Target          |
| Root `[locale]` layout JS     | 182 KB | 166.0 KB            | Ratchet         |
| Marketing home, route JS      | 120 KB | 105.7 KB            | Target (#97)    |
| Marketing home, first load    | 450 KB | 445.7 KB            | Cap (#97, #818) |
| Marketing pricing, route JS   | 120 KB | 99.1 KB             | Target (#97)    |
| Marketing pricing, first load | 444 KB | 439.1 KB            | Cap (#97, #818) |
| Widget (`public/widget.js`)   | 20 KB  | 17.6 KB             | Target          |

The marketing target is route JS ≤ 120 KB (owner decision, #97). A first load
can't go below the shared root runtime (React + Next.js, 173.9 KB), so the
first load is capped instead of held to 120 KB.

A ratchet is the measured value plus about 1 %: it stops growth, and is
lowered as the bundle is trimmed. Raise it only with a reason in the PR.

**Lighthouse** (`.github/workflows/lighthouse.yml`, `apps/web/lighthouserc.json`):
default mobile emulation (Slow 4G, 4× CPU), 3 runs per page, median. The slow
connection is really applied (`throttlingMethod: devtools`), not estimated: the
estimate counts every script before the first picture, loaded or not (owner
decision, #1285). `/en`, `/ar`, `/en/pricing` and the hosted chat are opened at
their final address, so the redirect from `/` or `/pricing`, about 0.6 s on
Slow 4G, is not in the numbers.
On every page, LCP above 2.5 s or CLS above 0.1 fails the job. TBT above
200 ms only warns (owner decision, #97). TBT is the lab stand-in for INP; on CI
it moves up to 4× between runs, and most of it is the shared React/Next
runtime. Real-user data (INP) judges it after launch, and the client JS
budgets above are the fine-grained guard.

Baselines with the older, estimated connection (median of 3 runs) from two CI runs on `ubuntu-latest` (PR #472) and
6 runs on a local production build. CLS depends on the fallback fonts and TBT
on the CPU, so the ratchets follow CI:

| Page                                            | LCP CI          | CLS CI   | TBT CI      | Local LCP / CLS / TBT     |
| :---------------------------------------------- | :-------------- | :------- | :---------- | :------------------------ |
| `/` (→ `/en`)                                   | 1,586, 1,281 ms | 0.225    | 406, 774 ms | 1,589 ms / 0 / 860 ms     |
| `/ar`                                           | 1,100, 1,432 ms | 0.206    | 305, 395 ms | 1,401 ms / 0.092 / 562 ms |
| `/pricing` (→ `/en/pricing`)                    | 958, 1,301 ms   | 0.005    | 270, 507 ms | 1,268 ms / 0 / 531 ms     |
| Hosted chat (`/chat/baynun-demo/support-guide`) | 1,255, 1,409 ms | 0, 0.556 | 613, 833 ms | 1,324 ms / 0.328 / 797 ms |

Fixed since: the `/` and `/ar` shift was the body-font swap (#820, fonts now
`optional`), and the hosted chat shift was the phone consent banner pushing the
chat when it mounted (#838, now an overlay). CI after both (median of 3): CLS 0
on all four pages, LCP 1,099–1,889 ms, TBT 145–906 ms. The job summary lists
the largest shift per page.

---

## 4. Explicitly Deferred Capabilities (Post-Phase 1)

To protect delivery velocity, security, and simplicity, the following capabilities are explicitly deferred:

- **Agentic RAG, GraphRAG & A2A:** Deferred until empirical benchmark suites demonstrate necessity.
- **Proactive Triggers:** Deferred to Phase 4.

The repo has code for messaging channels (WhatsApp, Telegram, Messenger, Instagram), voice, outbound campaigns and a flow canvas. WhatsApp writes are behind `NEXT_PUBLIC_FLAG_WHATSAPP_CONNECT`, off by default. This section does not say which of them are live for customers.
