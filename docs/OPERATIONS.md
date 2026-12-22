# Baynun — Operational Runbooks & Observability Guide

Purpose: telemetry, settings, invoices, cost and margin alerts. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review

---

## 1. Observability Stack & Telemetry

Baynun integrates telemetry into the `@workspace/monitoring` and `@workspace/shared/logger` pipelines:

```
[Application Events] ──► Pino Structured JSON Logs ──► stdout / CloudWatch / Datadog
[AI Span Traces]     ──► OpenTelemetry Collector   ──► Langfuse / Sentry Tracing
[Operational Metrics]──► Prometheus / StatsD      ──► Grafana Dashboard
```

### Key Operational Metrics & OpenTelemetry Instrumentation

All AI interactions and vector retrieval operations emit OpenTelemetry (OTEL) standard spans:

| Span Name            | Target Component             | Tracked Attributes & Metrics                                                                                                                   | Target SLA / Threshold             |
| :------------------- | :--------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------- |
| `vector.retrieve`    | pgvector + FTS Hybrid Search | `db.system: pgvector`, `retrieval.duration_ms`, `matches.count`, `scores.max_dense`, `scores.max_rrf`                                          | < 150ms (p95)                      |
| `model.generate`     | Vercel AI SDK Gateway        | `gen_ai.system`, `gen_ai.request.model`, `latency.ttft_ms`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cost_usd` | TTFT < 800ms (p95), Total < 3500ms |
| `guardrail.evaluate` | Grounding & Refusal Guard    | `guardrail.grounded`, `guardrail.refusal_reason`, `guardrail.threshold_evaluated`                                                              | Refusal rate: 5–15% baseline       |
| `tool.mcp.execute`   | Controlled MCP Tool Adapter  | `mcp.tool_name`, `mcp.duration_ms`, `mcp.status`, `mcp.permission_verified`                                                                    | < 1,000ms                          |
| `error.record`       | Exception Handler            | `error.type`, `error.message`, `http.status_code`, `workspace_id`                                                                              | Error rate < 0.1%                  |

### OpenTelemetry Collector & Langfuse Export Configuration

- Telemetry is batched and asynchronously exported via OTLP/gRPC to Langfuse and monitoring backends without introducing latency on client SSE streams.
- Client-side redaction middleware strips credit card numbers, email addresses, and phone numbers before exporting trace spans.
- Token costs are dynamically computed at the span conclusion using the pricing matrix in `@workspace/billing`.

---

## 2. Operational Runbooks

### Runbook 1: Ingestion Job Failures / Dead Letter Processing

- **Symptom:** Source status stuck in `failed` or `indexing` for > 15 minutes.
- **Triage Steps:**
  1. Inspect `ingestion_job` record in database for `error_message` and `attempts`.
  2. If error is `DoclingTimeout` or `MemoryLimitExceeded`: Check source file page count and file size in S3.
  3. If corrupt PDF/file signature: Notify workspace admin with actionable validation failure notice.
  4. To replay job safely:
     ```sql
     UPDATE ingestion_job SET status = 'queued', attempts = 0 WHERE id = 'job_...';
     ```

### Runbook 2: Upstream AI Model Outage / 503 Provider Degraded

- **Symptom:** Spike in chat generation timeouts or HTTP 502/503 errors from Model Gateway.
- **Triage Steps:**
  1. Model Gateway automatically catches 5xx errors from OpenAI.
  2. Failover logic shifts execution to secondary model provider (e.g. Anthropic `claude-3-5-haiku` or Google Gemini).
  3. If all providers degraded, system falls back to immediate polite human escalation:
     _"Our automated assistant is temporarily experiencing delays. Connecting you with our team now."_

### Runbook 3: Abuse & Distributed Rate Limit Triggering

- **Symptom:** Single IP or malicious session flooding `/api/widget/chat`.
- **Triage Steps:**
  1. Automated rate limiter triggers HTTP 429 (`Too Many Requests`) with `Retry-After: 60`.
  2. If flood persists, edge firewall drops requests at the CDN layer.
  3. Operator can temporarily pause the affected agent from the Agent Studio dashboard (`status = 'paused'`).

## 3. Tax invoices (ZATCA phase 1 format)

> **After launch (#73, #839).** Launch billing is Stripe via Brngt LLC, which issues Stripe invoices and receipts; this section applies once Moyasar and ZATCA return.

> **Review required before real use.** This code generates invoices in the
> ZATCA phase 1 (generation) format. It is not a compliance certification. An
> accountant or ZATCA must review the invoices, the numbering and the seller
> details before invoices are issued to real customers.

**Off by default.** Invoicing runs only when the platform seller profile is
complete. While it is off, payments work as before and nothing is generated.
A live payment key needs it: the production check refuses `sk_live_`/`rk_live_`
while a required variable below is missing or invalid (section 4).
The super-admin home page (`/admin`) shows whether invoicing is on and which
variables are missing; the API and worker also log one warning line.

Set these on the web app **and** the worker (they share the settlement path):

| Variable                      | Required | Rule                                                    |
| ----------------------------- | -------- | ------------------------------------------------------- |
| `ZATCA_SELLER_NAME_AR`        | yes      | legal name in Arabic (must contain Arabic)              |
| `ZATCA_SELLER_VAT_NUMBER`     | yes      | 15 digits                                               |
| `ZATCA_SELLER_ADDRESS_LINE_1` | yes      | national address in Arabic (building, street, district) |
| `ZATCA_SELLER_CITY`           | yes      | city                                                    |
| `ZATCA_SELLER_POSTAL_CODE`    | yes      | 5 digits                                                |
| `ZATCA_SELLER_NAME_EN`        | no       | English legal name                                      |
| `ZATCA_SELLER_CR_NUMBER`      | no       | commercial registration, 10 digits                      |
| `ZATCA_SELLER_ADDRESS_LINE_2` | no       | extra address line                                      |
| `ZATCA_INVOICE_PREFIX`        | no       | `A-Z 0-9 -`, up to 12 chars; default `INV`              |

How it works:

- **One invoice per confirmed payment**, written in the same database
  transaction as the payment's `payment_event` (type `confirmed`) row, by the
  webhook or the reconciliation job, whichever settles it first. Unique on the
  ledger row id and on the provider payment id.
- **Prices include VAT.** The configured plan price is the amount charged. Net
  = round(total / 1.15) to the nearest halala, VAT = total - net
  (`packages/api/src/modules/billing/zatca/vat.ts`).
- **Numbering** is gapless and strictly increasing per seller VAT number: a
  counter row (`tax_invoice_counter`) is incremented under a row lock in the
  invoice's own transaction, so a rollback never uses a number. Changing the
  VAT number starts a new sequence; changing the prefix does not.
- **Immutable.** There is no update or delete path in code, and database
  triggers reject `UPDATE`/`DELETE` on `tax_invoice` and `tax_invoice_line`,
  and a line insert for an invoice issued in an earlier transaction.
  Invoices survive the deletion of the workspace. (`TRUNCATE`, used only by
  the local `db:reset` script, is not blocked.)
- **QR**: Base64 of the 5-tag TLV (seller name in Arabic, VAT number, issue
  time `YYYY-MM-DDTHH:mm:ssZ`, total with VAT, VAT total), checked against
  ZATCA's published example. Rendered as an SVG image on the invoice page.
- **Credit notes** (#144): every refund or void of an invoiced payment gets a
  credit note (`tax_credit_note`) in the same transaction as its
  `payment_event` (type `refunded` or `voided`) row, pointing at the invoice
  it credits; the invoice itself is never edited. Its own gapless series per
  seller VAT number (`tax_credit_note_counter`, same locking as invoices),
  numbered `<prefix>-CN-000001`. A refund credits its own amount, a void the
  rest of the invoice; all credit notes of an invoice add up to at most the
  invoice, and a full reversal to exactly its net, VAT and total. Seller and
  buyer are copied from the invoice; it has its own QR (same 5 tags, its own
  time and amounts). Append-only (trigger `tax_credit_note_append_only`).
  Written only while invoicing is on, and only for a payment that has an
  invoice (a payment voided before capture has none). Not shown in the app
  yet: query `tax_credit_note`.
- **Viewing**: Billing settings > Invoices (workspace owners and admins). The
  invoice page is printable; "print to PDF" from the browser is the PDF path
  for now.

**Live billing guard.** `packages/api/src/modules/billing/zatca/readiness.ts`
lists the ZATCA flows live billing needs and whether each is built; the
production check refuses a live payment key (`sk_live_`/`rk_live_`) while a
required one is a stub, or while the seller profile is incomplete so invoicing
is off (section 4). Required and built: simplified invoices and credit notes.
Phase 2 is not required: the owner moved it post-launch (#144, 2026-12-06).

Not built (follow-ups): phase 2 Fatoora integration (XML, cryptographic
stamp, reporting/clearance) behind the `getFatooraReporter` seam in
`zatca/phase2.ts`; credit notes in the billing UI; a generated PDF file; buyer
VAT number and address fields on the workspace; standard (B2B) tax invoices.
ZATCA allows a simplified invoice for a B2B sale only below SAR 1,000, so
business customers paying more need a standard tax invoice (post-launch with
phase 2 by the owner's #144 decision).

## 4. Production configuration

Production (`NODE_ENV=production`) validates its configuration at **build** (`next build`) and at **start** (web server and worker), and stops with one error that lists every missing or unsafe setting by name. Values are never printed. The rules live in one module, `packages/api/src/production-config.ts`, on top of the lenient development presets; each rule has a unit test. `SKIP_ENV_VALIDATION=1` only switches off the per-preset schema parsing: it does **not** disable this check.

The two templates (`.env.example`, `apps/web/.env.example`) document every variable the code reads. Their values are local-development fixtures: the sample `BETTER_AUTH_SECRET` strings in them are public and rejected in production, and `<your-...>` placeholders and the local docker stack's sample credentials (`baynun_local_dev`) are rejected.

| Group         | Required settings                                                                                                                                                                                                                                                                                                                                                       | Rules                                                                                                                                                                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core          | `DATABASE_URL` (postgres), `BETTER_AUTH_SECRET`, `URL`; web app only: `NEXT_PUBLIC_URL`, `NEXT_PUBLIC_PRODUCT_NAME`, `CONTACT_EMAIL`                                                                                                                                                                                                                                    | URLs must be `https` and not localhost (also `BETTER_AUTH_URL` when set); auth secret 32+ chars and not a template sample                                                                                         |
| Proxy         | `TRUSTED_PROXY_PROVIDER`                                                                                                                                                                                                                                                                                                                                                | one of `none`, `cloudflare`, `vercel`, `forwarded`, `gcp-lb` (`gcp-lb` only with Cloud Run ingress `internal-and-cloud-load-balancing`)                                                                           |
| Secrets vault | `SECRETS_ENCRYPTION_KEY`                                                                                                                                                                                                                                                                                                                                                | 32+ chars, generated per environment (`openssl rand -hex 32`)                                                                                                                                                     |
| Storage       | `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (`S3_REGION` optional)                                                                                                                                                                                                                                                                           |                                                                                                                                                                                                                   |
| Email         | `EMAIL_FROM`, `NODEMAILER_HOST`, `NODEMAILER_PORT`, `NODEMAILER_USER`, `NODEMAILER_PASSWORD`                                                                                                                                                                                                                                                                            | email verification and password reset depend on it                                                                                                                                                                |
| AI            | `AI_CHAT_PROVIDER` and `AI_EMBEDDING_PROVIDER` (`openai` or `offline`), or just `OPENAI_API_KEY`                                                                                                                                                                                                                                                                        | production must declare a provider; `offline` is allowed only when set on purpose; `openai` needs `OPENAI_API_KEY`; a live `AI_CHAT_MODEL` / `AI_UTILITY_MODEL` needs a price (built in, or in `AI_MODEL_PRICES`) |
| Billing       | The selected provider's keys only. The build selects **Moyasar** (`packages/billing/web/src/providers/selected.ts`, with `providers/index.ts` and `providers/env.ts`): `MOYASAR_SECRET_KEY` (`sk_test_`/`sk_live_`), `MOYASAR_WEBHOOK_SECRET` (16+ chars); `MOYASAR_PUBLISHABLE_KEY` optional (`pk_test_`/`pk_live_`). `STRIPE_*` is not read while Moyasar is selected | the guard reads the selection from the import-pure constant, so another provider's keys never stand in; with Stripe selected it requires `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` instead                     |
| Must be off   | `WHATSAPP_SIMULATOR_ENABLED`, `META_SIMULATOR_ENABLED`, `AUTH_RATE_LIMIT_MULTIPLIER`, `IP_RATE_LIMIT_MULTIPLIER`                                                                                                                                                                                                                                                        | simulator unset or false; multipliers unset or `1`                                                                                                                                                                |
| Allowed       | `CSP_REPORT_ONLY`, `AUTH_ANONYMOUS` and the other optional settings in the templates                                                                                                                                                                                                                                                                                    |                                                                                                                                                                                                                   |

**Model prices** (`AI_MODEL_PRICES`, optional): usage is metered in USD from a built-in price table (`packages/api/src/modules/ai/pricing.ts`). A model outside it, typically on an OpenAI-compatible endpoint, needs an operator price, or its turns would be recorded at cost 0 and the spend cap would never trip. Format: comma-separated `model=input/output`, USD per 1M tokens, for example `AI_MODEL_PRICES=qwen3:8b=0.05/0.2,my-model=1/2`. An operator price wins over the built-in one. Production refuses to start when the live chat or utility model has no price, and a per-agent stored model without a price is replaced by the platform model.

**Chat turn deadline**: a turn whose model sends nothing for 45 s (before the first token or between two), or that streams for more than 3 min in total, is ended as errored: the usage is estimated and metered once, the visitor sees a translated "took too long" message (on WhatsApp it is sent as a message), and nothing is stored as the reply. The bounds are constants in `packages/api/src/modules/chat/model-gateway.ts` (`TURN_IDLE_TIMEOUT_MS`, `TURN_TOTAL_TIMEOUT_MS`).

Optional integrations (Chatwoot, OpenTelemetry, Sentry, analytics, OAuth providers) are validated by their own presets only when set.

**Billing provider (Moyasar)** (until #846 merges; launch billing is Stripe via Brngt LLC, #839): the billing webhook is served at `/api/billing/webhook/<provider>`, so with Moyasar selected it is `<URL>/api/billing/webhook/moyasar` (there is no Stripe webhook route). Register it on the Moyasar dashboard with the `MOYASAR_WEBHOOK_SECRET` value as the secret token and the `payment_paid`, `payment_failed`, `payment_refunded` and `payment_voided` events. Set the Moyasar keys on the web app **and** the worker: the worker runs payment reconciliation only while Moyasar is selected and `MOYASAR_SECRET_KEY` is set. Test keys (`sk_test_`) run the same code against Moyasar's test environment. A live secret key (`sk_live_`) is refused while a ZATCA flow required for launch is still a stub or the ZATCA seller profile is incomplete (section 3); the web build checks this too, so pass the `ZATCA_SELLER_*` build args (`docs/runbooks/deploy.md`). Seat sync and usage metering are no-ops with Moyasar (flat plans only).

**Running a production build on a developer machine or in CI** (the E2E job does this against `http://localhost:3000`): set `ALLOW_LOCAL_PRODUCTION=true`. It relaxes only the https/non-localhost URL rule and the rate-limit-multiplier rule, and only while `URL` itself is a localhost URL, so it has no effect on a public deployment. CI and the E2E harness (`apps/web/playwright.config.ts`, `.github/workflows/tests.yml`) supply explicit, public, non-secret test values for the secrets the templates intentionally do not ship; those values are accepted only for such a local run.

**Deployment checklist**: set every setting above in the host's environment (Secret Manager for the Cloud Run web service and worker pool, see `infra/gcp/README.md`) for the Production environment, including at build time, since `next build` runs the same check; the check runs again at every start, which is the guarantee (a cached build does not re-run it). The worker runs the same check without the web-only settings. Do not pass secrets to an image build as `ARG`/`ENV` (they end up in image metadata): use BuildKit secret mounts, or build on the host that holds them. The images are built from the committed `apps/web/Dockerfile` and `apps/worker/Dockerfile` (secrets as BuildKit `--secret` mounts, non-secret settings as build args; see `docs/runbooks/deploy.md`), which CI builds and smoke-tests in `.github/workflows/docker-images.yml`. The former `turbo gen docker` template was removed (#218): it built with `SKIP_ENV_VALIDATION=1` and no values, so its image failed the production check at `next build`, and running it would have overwritten the committed `apps/web/Dockerfile` and `.dockerignore`.

## 5. Database lock and idle-transaction timeouts

Every pool made by `createDatabase` in `packages/db/src/server.ts` (the shared `db` used by the web app and the worker, and every dedicated pool) starts each connection with two Postgres settings, sent as startup parameters:

| Setting                               | Default | Constant                            | Effect                                                                                                                                                                            |
| ------------------------------------- | ------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lock_timeout`                        | 10 s    | `DB_LOCK_TIMEOUT_MS`                | A statement waiting longer for a row, table or advisory lock (`pg_advisory_xact_lock`) fails with SQLSTATE `55P03` ("canceling statement due to lock timeout") instead of hanging |
| `idle_in_transaction_session_timeout` | 60 s    | `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | A transaction idle that long between statements is ended: Postgres terminates the session (SQLSTATE `25P03`), rolls back and releases its locks; the pool reconnects              |

- **Longer waits opt in locally**: run `SET LOCAL lock_timeout = '...'` (or `SET LOCAL idle_in_transaction_session_timeout`) as the first statement of the transaction that needs it. A pool can also pass its own values in `createDatabase(url, { connection: { ... } })`; they replace the defaults key by key. Existing tighter bounds stay as they are: the knowledge indexer's job-row finish and lease heartbeat use `SET LOCAL lock_timeout = '5s'`, the rate-limit pool uses 1 s.
- **Network calls inside a transaction** must stay well under 60 s per gap (Moyasar calls time out at 10 s, Chatwoot at 5 s). Do not await a model call inside a transaction.
- **Not covered**: `drizzle-kit migrate` (connects through `drizzle.config.ts`) and the E2E helpers that call `postgres()` directly keep the server defaults. `db:seed` and the auth seed run through the pool and finish well inside both bounds; `db:reset` now fails after 10 s if another session holds a table lock, instead of waiting.
- **A `55P03` or `25P03` in the logs** means a transaction held a lock or sat open too long: find the holder in `pg_stat_activity` / `pg_locks` and fix the code path rather than raising the default.
- **Connection poolers**: the settings are startup parameters, like the rate-limit pool's existing `statement_timeout`. Point `DATABASE_URL` straight at Postgres. PgBouncer (any pool mode) rejects unknown startup parameters at connect unless they are listed in `ignore_startup_parameters`, and then drops them; behind such a pooler, set the same defaults on the server instead (`ALTER ROLE <app_role> SET lock_timeout = '10s'; ALTER ROLE <app_role> SET idle_in_transaction_session_timeout = '60s';`).

## 6. AI cost, margin and provider spend caps

The admin report **AI margins** (`/admin/margins`, API `GET /api/admin/margins?month=YYYY-MM`, platform admins only) shows, per workspace and UTC month: AI cost, WhatsApp fees, revenue, gross margin (USD) and margin percent, lowest margin first, with platform totals (issue #588). It reads recorded data only, never a provider API:

| Column        | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI cost       | `ai_cost_event.estimated_cost_usd` (every metered turn, embedding and utility call, USD from the model price table and `AI_MODEL_PRICES`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| WhatsApp fees | An **estimate**: delivered or read template messages on WhatsApp (`message.metadata.whatsappTemplate`) times a per-category rate (`WHATSAPP_TEMPLATE_FEES_USD`, default `marketing=0.0455,utility=0.0115,authentication=0.0115`). A template that was deleted is counted at the marketing rate. Service replies inside the 24h window are free under Meta's per-message pricing and are not counted. Check the rates against Meta's current rate card for the numbers' country.                                                                                                                                                           |
| Revenue       | Moyasar: `payment_attempt` amounts net of refunds; a plan period is spread evenly over its days (a yearly plan adds a twelfth a month), one-time payments and top-ups count in the month paid. Stripe, Lemon Squeezy, Polar (no amounts stored): the configured monthly plan price of each `active` or `canceled` `subscription` row, times the share of the month's days it was active (from creation or the trial's end to the period end; `past_due`, `unpaid` and `paused` rows are left out); each succeeded `order` counts its price in the month it was bought. Per-seat and tiered variants have no single price and add nothing. |

**Current month**: costs are month to date, so revenue is too: periods and monthly prices count only up to now, and the margin compares like with like. Past months count in full.

**Approximate history**: Stripe, Lemon Squeezy and Polar store one row per subscription with its current plan and status, not a history, so their revenue for past months uses today's plan and status and is approximate (a plan change or a lapse is applied to every month). Moyasar periods are one row each and exact. No snapshot is kept.

**Unattributed revenue**: payments billed to a reference that is not a workspace (personal billing, or a workspace since deleted) are not in the rows or totals; their sum is shown above the table.

**Currency**: everything is reported in USD. SAR amounts (Moyasar, and the billing config prices, which are halalas like the admin MRR) are converted at `BILLING_SAR_PER_USD` (default `3.75`, the SAR peg). Revenue in any other currency is left out and named on the page, never guessed.

**WhatsApp fees on the usage page** (issue #413): hidden by default. Set `WHATSAPP_FEES_PASS_THROUGH=true` only once workspaces are actually billed for WhatsApp template fees (an owner decision); the workspace Billing page then shows this UTC month's delivered or read template messages and their fees, priced with the same rate card (`WHATSAPP_TEMPLATE_FEES_USD`) and converted to SAR at `BILLING_SAR_PER_USD`. No other fee model is used.

**Alerts**: the worker (`runAiMarginAlertLoop`, hourly; one worker at a time under a Postgres advisory lock) emails every verified platform admin (`user.role` includes `admin`) once per UTC month per alert:

- a workspace's gross margin is below `AI_MARGIN_ALERT_PERCENT` (default `50`), or it has costs and no revenue; only workspaces with at least $1 of AI and WhatsApp cost that month alert (`DEFAULT_MIN_ALERT_COST_USD`), so early-month noise stays quiet;
- the platform's total AI cost this month reaches `AI_MONTHLY_SPEND_CAP_USD` (unset: no cap alert).

Each alert is claimed in `ai_margin_alert` (unique per month, kind and workspace) before it is sent and stamped `sent_at` after, so several workers send it once. If every send fails the claim is released and the next pass retries; a claim still unsent after 15 minutes (its worker died) is sent again, so delivery is at least once. The month's AI cost total reads the `ai_cost_event (created_at, workspace_id, estimated_cost_usd)` index. Email must be configured (`EMAIL_FROM`, `NODEMAILER_HOST`) and `URL` set. A worker scoped to one workspace (tests) does not run the pass.

**Spend caps, outermost first**:

1. **AI provider (hard stop)**: set a monthly budget or usage limit on the provider account itself (OpenAI: organization or project budget in the platform dashboard, with an email alert). Set it above `AI_MONTHLY_SPEND_CAP_USD` (for example 1.5 times) so the in-app alert arrives first; when the provider limit is hit every AI call fails and turns end as errored.
2. **Platform cap (alert)**: `AI_MONTHLY_SPEND_CAP_USD`, above. It alerts; it does not stop AI.
3. **Per workspace (hard stop)**: each workspace's monthly AI spend cap (`workspace_abuse_config.monthly_spend_cap_usd`, else the plan default: Free $5, Premium $100, Enterprise $1,000 in `packages/billing/shared/src/config/entitlements.ts`). Reaching it pauses AI replies for that workspace until the next month or until the cap is raised.
4. **WhatsApp (Meta)**: template fees are billed by Meta to the WhatsApp Business Account's payment method; set a spending limit there. The report's WhatsApp column is an estimate to reconcile against Meta's invoice, not the invoice.

## 7. Customer health score

The admin page **Customer health** (`/admin/health`, API `GET /api/admin/health?level=at_risk|watch|healthy&limit=1-500`, platform admins only) scores every workspace from 0 to 100, riskiest first, with the reasons (issue #586). It reads recorded data only, never a provider API, and stores nothing; each signal is one platform-wide query through the per-workspace indexes.

Every workspace starts at 100 and loses each signal's points; the weights add up to 100, so the contributions always explain the score (`packages/api/src/modules/admin/health/calc.ts`):

| Signal (weight)           | Source                                                                                                                                                                                                                                                                | Points lost                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Activation (20)           | An AI reply with a citation (`message_source`), not a refusal: the funnel's activation (#352)                                                                                                                                                                         | 20 if never                                                                     |
| Weekly conversations (20) | Customer conversations (not the playground) started in the last 7 days, and the 7 before                                                                                                                                                                              | 20 if none; 10 if under 5, or at most half of a week of 5+                      |
| Handover rate (15)        | Of the last 7 days' conversations, those a person took part in (#607's check); needs 5 conversations                                                                                                                                                                  | 15 at 50% or more; 8 at 25% or more                                             |
| Quota use (10)            | AI credits used this UTC month over the enforced limit (plan allowance plus unexpired credits)                                                                                                                                                                        | 10 at 100%; 5 at 80%                                                            |
| Last owner login (15)     | The newest sign-in or refresh of any owner's session (impersonated sessions left out)                                                                                                                                                                                 | 15 if over 30 days; 8 if over 14 days; 0 when no session is on record (unknown) |
| Failed payments (20)      | Moyasar attempts the gateway failed or rejected (not our own `invoice_create_failed`) or renewal invoices expired, failed or expired in 30 days and not paid since; failed orders not bought since; past-due or unpaid subscriptions not superseded by a later period | 20 if any                                                                       |

Below 50 is **at risk**, below 75 **watch**, the rest **healthy**. A signed-out session is deleted and no durable last sign-in is stored, so an owner with no session on record is "unknown" and costs nothing (not "idle").

**Weekly digest**: the worker (`runHealthDigestLoop`, hourly; one worker at a time under a Postgres advisory lock) emails every verified platform admin the 10 riskiest stores that are not healthy, each with its score and the signals that cost it points, once per ISO week (UTC), in the first pass of the week. The week is claimed in `health_digest` before the email is sent and stamped `sent_at` after: if every send fails the claim is released and the next pass retries; a claim still unsent after 15 minutes is sent again (at least once). Email must be configured and `URL` set. A worker scoped to one workspace does not run it.
