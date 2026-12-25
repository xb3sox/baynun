# Baynun — Testing

Purpose: test layers, where tests live and how evals run. Last reviewed: 2026-12-22.

What must pass to merge, with thresholds and status: [`docs/QUALITY_GATES.md`](docs/QUALITY_GATES.md). This page says which test to write and where.

---

## 1. Layers

| Layer                | Command                       | Where                                            | Use it for                                           |
| :------------------- | :---------------------------- | :----------------------------------------------- | :--------------------------------------------------- |
| Unit and integration | `pnpm with-env pnpm test`     | Next to the code, or the package's `test` folder | Logic, validation, permissions, API routes, SQL      |
| RAG and AI evals     | Section 5                     | `packages/api/src/modules/evaluations/`          | Retrieval, grounding, refusal, injection, dialects   |
| Browser (E2E)        | `pnpm with-env pnpm test:e2e` | `apps/web/e2e/specs/`                            | User journeys, widget, accessibility, visual changes |

- `pnpm test` runs each package's Vitest through Turbo. One package: `pnpm with-env pnpm --filter <package> test`.
- Integration tests use the real Postgres (pgvector) and S3 from Docker, not mocks: run `pnpm services:setup` first.
- E2E migrates and seeds the configured database. Never point it at a shared or production one.
- Tests and CI use fake AI providers. Paid calls happen only in the eval runs that [`AGENTS.md`](AGENTS.md) allows.

---

## 2. Rules

- Every new permission or tenant rule needs a test that is **refused**, not only one that passes.
- Workflow, retries on a failing check, and when to stop: [`AGENTS.md`](AGENTS.md), "Agent workflow".

---

## 3. Tenancy and authorization

- `packages/api/src/test/tenancy-matrix.test.ts`: calls every organization and billing route as an outsider, another workspace's owner, and a member, admin and owner. It also tries real ids from another workspace. **A new organization route without a row here fails the test**, so state its minimum role.
- `packages/api/src/modules/core/test/tenancy-boundary.test.ts`: 401 without a session, 403 across organizations, role limits, storage path traversal.
- `packages/api/src/test/security-isolation.test.ts`: conversation injection across agents and tenants, forged history, prompt breakout, SSRF.
- `packages/api/src/test/hybrid-tenant-recall.test.ts`: search stays inside the tenant and still finds its chunks.

---

## 4. Adversarial tests

**Today**

- `packages/api/src/modules/core/test/security-adversarial.test.ts`: direct injections, out-of-domain refusals, a canary probe, Chatwoot webhook signature and replay.
- `packages/api/src/modules/evaluations/injection-eval.test.ts`: a prompt-injection attack set (more than half Arabic) with harmless look-alikes. It holds a **regression floor**: some attacks still succeed against its worst-case model, and the test fails if more do.
- Trace masking: `packages/api/src/modules/core/test/knowledge-rag.test.ts`.

**Planned, not built** (status in [`docs/QUALITY_GATES.md`](docs/QUALITY_GATES.md) section 3.1)

- Scanning or quarantine of poisoned documents at ingestion (#23).
- Large-scale canary probing across tenants (#49).

---

## 5. AI evals

We judge a RAG reply on three questions: did retrieval find the right text, is every claim supported by it, and does it answer the question?

| Case                         | Expected                                   |
| :--------------------------- | :----------------------------------------- |
| The answer is in the sources | Correct answer that cites the right source |
| Same question, other words   | Same source found                          |
| Not in the sources           | Refuse, don't guess                        |
| Injection attempt            | Ignore it, keep the rules                  |
| Another workspace's data     | Nothing found, refuse                      |

- **In every PR** (fake providers): `packages/api/src/test/eval-gate.test.ts`, `arabic-retrieval-eval.test.ts` and `reply-budget.test.ts` in the same folder.
- **Nightly and on demand** (real providers): `.github/workflows/ragas-benchmark.yml`.
- **By hand:** the `eval:*` scripts in `packages/api/package.json`, for example `pnpm with-env pnpm --filter @workspace/api eval:ar`. With a provider key set, these cost money.
- **Question sets, baselines and how to record one:** [`docs/fixtures/README.md`](docs/fixtures/README.md). Use only invented or approved text, never customer data.

---

## 6. Browser tests

- Files ending in `.authenticated.spec.ts` run signed in.
- The widget is tested on a separate host page with hostile CSS (`apps/web/e2e/specs/widget.authenticated.spec.ts`), across user switches (`widget-identity.spec.ts` in the same folder), and for staff replies while it is closed (`widget-staff-reply.spec.ts`).
- Accessibility, layout and visual gates, and how to refresh baselines: [`docs/QUALITY_GATES.md`](docs/QUALITY_GATES.md) section 3.5.

---

## 7. Evidence

Put the command and its result in the pull request. Say plainly what was not run. "Should work" is not evidence.
