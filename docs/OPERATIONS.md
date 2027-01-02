# Baynun — Operations

Purpose: telemetry, settings, invoices, cost and margin alerts. Last reviewed: 2026-12-22.

During an incident, start with the [incident response runbook](runbooks/incident-response.md). Customer questions: [support playbook](runbooks/support-playbook.md).

---

## 1. Observability Stack & Telemetry

| Signal    | Where it goes                                                                                                                                   | Turn it on                                                  |
| :-------- | :---------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------- |
| Logs      | stdout and stderr                                                                                                                               | Always; `LOG_FORMAT=json` writes one JSON object per line   |
| AI traces | Any OTLP/HTTP collector, sent in batches, plus a log line per span                                                                              | `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` |
| Errors    | PostHog, from web, API and worker                                                                                                               | `NEXT_PUBLIC_POSTHOG_KEY`                                   |
| Health    | `GET /api/health` (process), `GET /api/ready` (database), `GET /api/worker-health` (worker; [monitor setup](runbooks/go-live.md#uptime-alerts)) | Always                                                      |
| Alerts    | On Google Cloud: uptime, 5xx, database, worker errors and heartbeat (`infra/gcp/monitoring.tf`)                                                 | Applied with Terraform                                      |

Sentry has an adapter in `packages/monitoring/web/src/providers/sentry` but is not wired. There is no metrics server (Prometheus, StatsD) and Langfuse is only proposed ([ADR-009](decisions/ADR-009-langfuse-ai-observability.md)).

- **AI and email outages:** a failed model or mail call is one PostHog exception with `outage` set to `ai` or `email`, plus `provider`, `code` and `statusCode` when known (`packages/monitoring/web/src/outage.ts`). A failed email, short text or background call waits for its report (at most 2 seconds) before it returns; a chat reply sends its error first and closes after the report. Query rewriting, reranking and the search in a chat turn do not wait: the turn goes on. Left out: a visitor who leaves, and the short time limits of query rewriting. The speech services of voice calls are not covered.
- **Spans, attributes and masking:** [`ARCHITECTURE.md`](../ARCHITECTURE.md) section 6. Scores, per-step timings and cost are in the log line, not on the exported span.
- **Latency, error and cost targets:** [`QUALITY_GATES.md`](QUALITY_GATES.md) section 3.3.
- **Cost per call:** computed from `packages/api/src/modules/ai/pricing.ts` and `AI_MODEL_PRICES` (section 4), stored in `ai_cost_event`.

---

## 2. Operational Runbooks

### Runbook 1: A knowledge source failed or is stuck

Transient failures are retried with backoff. A job whose worker died is requeued by the reaper after about 15 minutes. Act when a source stays `failed`, its latest job is `failed` (a failed refresh leaves the source `ready`), or it stays `indexing`. One attempt may run up to 30 minutes: if the job's `heartbeat_at` is recent, it is still running.

1. Check that the worker is running. Without it, jobs stay `queued`.
2. Read `status`, `attempts` and `error_message` of the source's latest `ingestion_job`. The raw error is only there and in the logs; customers see a safe reason (`packages/api/src/modules/knowledge/failure-reason.ts`).
3. **Problem with the file** (unsupported type, bad PDF signature, too large, too many rows, parsing timed out, no text): retrying won't help. Tell the workspace what to fix.
4. **Temporary problem** (storage, provider, network): re-sync the source from the dashboard. Pasted text and Q&A can't be re-synced and must be entered again. Pasted text can be copied from `data_source.article_body`; Q&A text is not kept.
5. **Limit reached** (workspace storage quota or monthly AI spend): retrying won't help until space is freed or the limit is raised.

Don't requeue by editing `ingestion_job` in SQL: the source's status is not reset, a finished job has lost its payload, and a source may have only one active job.

### Runbook 2: AI provider outage

1. Check the provider's status page, then the logs for failed `model.generate` spans and for embedding or retrieval errors.
2. If an agent uses another model, the platform's chat model answers when that model fails to start. **If the platform model itself is down, there is no automatic fallback**: replies end with an error, and conversations are not handed to a person automatically.
3. To move every agent, set `AI_CHAT_MODEL` to a model of another provider, for example `anthropic:<model>`, and redeploy web and worker. That provider's key must be set and the model must have a price (section 4). It overrides each agent's own choice. If `AI_UTILITY_MODEL` is set, change it too. Try it on staging first.
4. Embeddings do not move with it. If they are down, replies use full-text search alone (see below) and indexing fails until they are back.
5. For a long outage, post a status update and ask teams to answer from the inbox.

**Embeddings down**

- **Symptom:** the log warning `Query embedding failed: searched by full text only`, or `degraded` on `vector.retrieve` spans. Expect more refusals, most of all in Arabic.
- **What happens:** after at most 3 s (with one quick retry if the first call fails fast), replies use full-text search alone. The agent answers only when the question has at least four content words and one passage holds them all; otherwise it refuses. Short questions are therefore refused, and few Arabic ones are answered. A question in the knowledge base's own words can still match a passage that does not answer it, so spot-check replies in a long outage. These refusals are not recorded as knowledge gaps or counted as unanswered. Normal search returns with the first embedding that succeeds.
- **Triage:** read `reason` and `statusCode` in the warning. `rate_limit` that does not clear: check OpenAI credits and limits. `unavailable` with no status: check network access and `AI_BASE_URL`. Replies failing without this warning: likely a bad key, model or request (400, 401, 403, 404), which does not fall back.
- Ingestion, evals and the release gate do not fall back.

### Runbook 3: Abuse or a flood of requests

1. The limiter answers 429 with `Retry-After`. Limits apply per IP address, visitor session and workspace.
2. If one address looks like everyone, check `TRUSTED_PROXY_PROVIDER` (section 4): a wrong value puts all visitors behind one address.
3. Ask the workspace owner to tighten its limits or spend cap. Only the owner can change them (`packages/api/src/modules/abuse/router.ts`).
4. Still flooding: pause the agent in the dashboard. AI replies and their cost stop. The chat stays open: each new chat is still stored and alerts the team.

There is no firewall rule in this repo that drops traffic before the app. Add one at the host or CDN if you need it.

## 3. Tax invoices (ZATCA phase 1 format)

> **After launch (#73, #839).** Launch billing is Stripe via Brngt LLC, which issues Stripe invoices and receipts; this section applies once Moyasar and ZATCA return.

> **Review required before real use.** This code generates invoices in the
> ZATCA phase 1 (generation) format. It is not a compliance certification. An
> accountant or ZATCA must review the invoices, the numbering and the seller
> details before invoices are issued to real customers.

**Off by default.** Invoicing runs only when the platform seller profile is
complete **and Moyasar is the selected billing provider**; with Stripe it never
runs. While it is off, payments work as before and nothing is generated.
A live Moyasar key needs it: the production check refuses `sk_live_`/`rk_live_`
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
production check refuses a live Moyasar key (`sk_live_`/`rk_live_`) while a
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

| Group         | Required settings                                                                                                                                                                                                              | Rules                                                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core          | `DATABASE_URL` (postgres), `BETTER_AUTH_SECRET`, `URL`; web app only: `NEXT_PUBLIC_URL`, `NEXT_PUBLIC_PRODUCT_NAME`, `CONTACT_EMAIL`                                                                                           | URLs must be `https` and not localhost (also `BETTER_AUTH_URL` when set); auth secret 32+ chars and not a template sample                                                                                                                           |
| Proxy         | `TRUSTED_PROXY_PROVIDER`                                                                                                                                                                                                       | one of `none`, `cloudflare`, `vercel`, `forwarded`, `gcp-lb` (`gcp-lb` only with Cloud Run ingress `internal-and-cloud-load-balancing`)                                                                                                             |
| Secrets vault | `SECRETS_ENCRYPTION_KEY`                                                                                                                                                                                                       | 32+ chars, generated per environment (`openssl rand -hex 32`)                                                                                                                                                                                       |
| Storage       | `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (`S3_REGION` optional)                                                                                                                                  |                                                                                                                                                                                                                                                     |
| Email         | `EMAIL_FROM`, `NODEMAILER_HOST`, `NODEMAILER_PORT`, `NODEMAILER_USER`, `NODEMAILER_PASSWORD`                                                                                                                                   | email verification and password reset depend on it                                                                                                                                                                                                  |
| AI            | `AI_CHAT_PROVIDER` and `AI_EMBEDDING_PROVIDER` (`openai` or `offline`), or just `OPENAI_API_KEY`                                                                                                                               | production must declare a provider; `offline` is allowed only when set on purpose; `openai` needs `OPENAI_API_KEY`; a live `AI_CHAT_MODEL` / `AI_UTILITY_MODEL` needs a price (built in, or in `AI_MODEL_PRICES`)                                   |
| Billing       | The selected provider's keys only. The build selects **Stripe** (`packages/billing/web/src/providers/selected.ts`): `STRIPE_SECRET_KEY` (`sk_test_`/`sk_live_`, or a restricted `rk_` key), `STRIPE_WEBHOOK_SECRET` (`whsec_`) | the guard reads the selection from that constant, so another provider's keys never stand in; with Moyasar selected it requires `MOYASAR_SECRET_KEY` and `MOYASAR_WEBHOOK_SECRET` (16+ chars) instead, and checks `MOYASAR_PUBLISHABLE_KEY` when set |
| Must be off   | `WHATSAPP_SIMULATOR_ENABLED`, `META_SIMULATOR_ENABLED`, `AUTH_RATE_LIMIT_MULTIPLIER`, `IP_RATE_LIMIT_MULTIPLIER`                                                                                                               | simulator unset or false; multipliers unset or `1`                                                                                                                                                                                                  |
| Allowed       | `CSP_REPORT_ONLY`, `AUTH_ANONYMOUS` and the other optional settings in the templates                                                                                                                                           |                                                                                                                                                                                                                                                     |

**Model prices** (`AI_MODEL_PRICES`, optional): usage is metered in USD from a built-in price table (`packages/api/src/modules/ai/pricing.ts`). A model outside it, typically on an OpenAI-compatible endpoint, needs an operator price, or its turns would be recorded at cost 0 and the spend cap would never trip. Format: comma-separated `model=input/output`, USD per 1M tokens, for example `AI_MODEL_PRICES=qwen3:8b=0.05/0.2,my-model=1/2`. An operator price wins over the built-in one. Production refuses to start when the live chat or utility model has no price, and a per-agent stored model without a price is replaced by the platform model.

**Chat turn deadline**: a turn whose model sends nothing for 45 s (before the first token or between two), or that streams for more than 3 min in total, is ended as errored: the usage is estimated and metered once, the visitor sees a translated "took too long" message (on WhatsApp it is sent as a message), and nothing is stored as the reply. The bounds are constants in `packages/api/src/modules/chat/model-gateway.ts` (`TURN_IDLE_TIMEOUT_MS`, `TURN_TOTAL_TIMEOUT_MS`).

Optional integrations (Chatwoot, OpenTelemetry, PostHog, analytics, OAuth providers) are validated by their own presets only when set.

**Invite-only sign-up** (`AUTH_INVITE_ONLY`, optional, read by the web app at start): while it is on, a new account needs an invited waitlist entry or a pending, unexpired workspace invitation for the same email (#1030). Everyone else gets the waitlist.

- **Default:** unset means on when `NODE_ENV=production` (staging too) and off in development and tests. Only `true` and `false` are accepted.
- **Open sign-up for the public launch:** set `AUTH_INVITE_ONLY=false` and restart or redeploy the web app. Do it before sending the launch email: that email does not count as an invitation, and Admin → Waitlist does not send it while sign-up is invite-only (#1141).
- **Password sign-up needs the emailed link:** both invitation emails carry a signed token for that address, valid for 30 days (`packages/auth/src/lib/invite-token.ts`, keyed from `BETTER_AUTH_SECRET`; changing that secret ends every open link). The workspace link needs `URL` to be set. Magic link, one-time code and social sign-in need the invitation but not the link. For an email sent before this rule, use one of those or invite again.
- **Invite a store:** Admin → Waitlist → **Invite**, on an entry whose email is confirmed. It sends the invitation email. A workspace owner or admin invites teammates from the team settings as before; that also lets the teammate create an account.
- **Where it is enforced:** one place, the user-create hook (`packages/auth/src/lib/invite-only.ts`), which every sign-up method passes. Accounts made by an admin through the auth API need an invitation too. Guest accounts are always refused. The seed scripts write to the database directly and are not affected. People who already have an account always sign in.
- **Social sign-in** counts an invitation only when the provider has verified the email.
- **The email form says the same to everyone** ("if this email has an invitation..."), so it does not reveal who is invited. Signing in with an unconfirmed email sends the confirmation link again.
- **Growth limits:** an account may own 3 workspaces while sign-up is invite-only. Always: a new invitation is refused when members plus open invitations fill the plan's member limit, and accepting one is refused when members already do. After a trial ends or a downgrade, members and open invitations above the new limit stay as they are; people can join again once there is a free place.
- **Invitation emails:** a workspace sends at most 5 a day to one address and 100 a day in total (UTC days), resends included; one IP address can send 30 invite requests in 10 minutes. The limits are in `packages/auth/src/lib/rate-limit.ts`.
- **If the invitation lookup fails,** sign-up stays closed with a "try again" message (`SIGNUP_CHECK_FAILED`).
- **Limits:** a store that leaves the waitlist loses its invitation. One waitlist invitation can be used again: after a store changes its account email, the first address can create another account while its entry is still on the list. Each new account also starts its own free trial. Waitlist invitations are not written to an audit log.

**Billing provider (Stripe)**: launch billing is Stripe through Brngt LLC (#839). The webhook is `<URL>/api/billing/webhook/stripe`; only the selected provider has a webhook route.

- **Events to send:** `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `refund.created`, `refund.updated`, `refund.failed` (`packages/billing/web/src/providers/stripe/webhook/index.ts`).
- **Refunds:** a full refund of the current period's plan payment ends the plan and shows `refunded`, even if an earlier plan-change payment was kept; a payment made after the refund brings the plan back. A partial refund, or one of an older period, is only recorded. Each writes a `billing.payment.refunded` audit row for organization workspaces. A refund that is cancelled, or fails after it succeeded, gives the plan back.
- **Founding-50 seat:** goes back to the 50 once the subscription is cancelled in Stripe (status `canceled`, not only set to end) and all its payments are fully refunded. A store whose seat was granted by hand then needs a new grant (#984, #1033).
- **Grant a founding seat (#1033):** Admin → Organizations → the store → **Founding seat** → **Grant a seat**. Do it before the store pays; grant one seat per store. The card shows how many of the 50 are taken.
  - A grant takes a seat at once and holds it until the store pays, you take it back, or the workspace is deleted. Paying uses the same seat, and an abandoned checkout does not lose it.
  - The store then sees its founding price, VAT, total and the 24-month lock on its Billing page. A store with no seat sees the list price and a link to ask for one.
  - A store that already has a checkout open keeps that checkout's list price, and can still pay it. After granting, ask the store to close it, reload Billing and choose the plan again, before it pays: the new checkout closes the old one.
  - A grant is worth something only until the offer ends (`FOUNDING_OFFER.signBefore`). After that the card says it expired and the store pays the list price.
  - **Take back seat** works until the store pays, and closes a checkout it has open at the founding price. If Stripe does not close it within 8 seconds the seat is kept and the card says so: try again in a minute.
  - The store identity it proves (before or after the grant) is written on the seat, so the store cannot get a second seat from a new workspace. If that identity is on another seat already, payment still works and the log says `founding seats ... belong to one store`.
  - With Stripe, a store that cancels and subscribes again later pays the list price, and the Billing page says so before it pays.
  - Refused: all 50 seats are taken, the offer has ended, the store already pays for a plan, or the same connected store holds a seat in another workspace.
  - Each grant and withdrawal is in the workspace's audit log (`billing.founding_seat.granted`, `billing.founding_seat.withdrawn`) with who did it.
  - A store that connected Salla, Zid, Shopify or WhatsApp with a proven identity still gets a free seat at checkout without a grant (#689).
  - **Before a rollback** to a version without grants: the old code does not know grants. It would ask Stripe for a checkout open until a grant's far-future date, which Stripe refuses; with the statement below it treats a grant as a normal reservation and drops it after about 25 hours. First write down who has a grant, so you can grant again later: `select seat, workspace_id from founding_seat where starts_at is null and reserved_at >= '9999-12-31';`. Then run it. It changes production data: the owner approves it first.

    ```sql
    update founding_seat set reserved_at = now() at time zone 'utc' where starts_at is null and reserved_at >= '9999-12-31';
    ```

- **"The price changed" at checkout:** the Billing page was open while the price for this store changed (a seat granted, taken back or taken by others). The page reloads its prices; the store can try again.
- **"We can't take this payment yet" at checkout:** Stripe would charge another total than the Billing page shows, so checkout was refused and nothing was charged. Trying again does not help. A seat this checkout had just reserved is free again at once; a granted seat, or one an earlier checkout holds, stays. If the log also says `refused checkout ... not closed`, the seat stays reserved until the store's next checkout or for about 25 hours. The log line `[stripe] price ... charges ..., not the ... shown` names the price to fix in Stripe.
- **After a refund, cancel the subscription in Stripe too:** Baynun never does. Until then it bills again at renewal (and the plan comes back), its row reads `unpaid`, and the customer can neither start a new checkout nor delete the workspace or account.
- **Prices and Founding-50 coupons** are created in Stripe by the owner: [go-live runbook](runbooks/go-live.md).
- **Not available with Stripe:** top-up packs, ZATCA invoices (section 3) and the worker's payment reconciliation. Stripe's own webhook retries are the safety net, so watch failed deliveries in its dashboard.

**Moyasar (after launch, when selected again)**: the webhook is `<URL>/api/billing/webhook/moyasar`. Register it on the Moyasar dashboard with the `MOYASAR_WEBHOOK_SECRET` value as the secret token and the `payment_paid`, `payment_failed`, `payment_refunded` and `payment_voided` events. Set the Moyasar keys on the web app **and** the worker: the worker reconciles payments only while Moyasar is selected and `MOYASAR_SECRET_KEY` is set. Test keys (`sk_test_`) run the same code against Moyasar's test environment. A live secret key (`sk_live_`) is refused while a ZATCA flow required for launch is still a stub or the ZATCA seller profile is incomplete (section 3); the web build checks this too, so pass the `ZATCA_SELLER_*` build args (`docs/runbooks/deploy.md`). Seat sync and usage metering are no-ops with Moyasar (flat plans only).

**Running a production build on a developer machine or in CI** (the E2E job does this against `http://localhost:3000`): set `ALLOW_LOCAL_PRODUCTION=true`. It relaxes only the https/non-localhost URL rule and the rate-limit-multiplier rule, and only while `URL` itself is a localhost URL, so it has no effect on a public deployment. CI and the E2E harness (`apps/web/playwright.config.ts`, `.github/workflows/tests.yml`) supply explicit, public, non-secret test values for the secrets the templates intentionally do not ship; those values are accepted only for such a local run.

**Deployment checklist**: set every setting above in the host's environment (Secret Manager for the Cloud Run web service and worker pool, see `infra/gcp/README.md`) for the Production environment, including at build time, since `next build` runs the same check; the check runs again at every start, which is the guarantee (a cached build does not re-run it). The worker runs the same check without the web-only settings. Do not pass secrets to an image build as `ARG`/`ENV` (they end up in image metadata): use BuildKit secret mounts, or build on the host that holds them. The images are built from the committed `apps/web/Dockerfile` and `apps/worker/Dockerfile` (secrets as BuildKit `--secret` mounts, non-secret settings as build args; see `docs/runbooks/deploy.md`), which CI builds and smoke-tests in `.github/workflows/docker-images.yml`. The former `turbo gen docker` template was removed (#218): it built with `SKIP_ENV_VALIDATION=1` and no values, so its image failed the production check at `next build`, and running it would have overwritten the committed `apps/web/Dockerfile` and `.dockerignore`.

## 5. Database lock and idle-transaction timeouts

Every pool made by `createDatabase` in `packages/db/src/server.ts` (the shared `db` used by the web app and the worker, and every dedicated pool) starts each connection with two Postgres settings, sent as startup parameters (except behind a transaction pooler, see below):

| Setting                               | Default | Constant                            | Effect                                                                                                                                                                            |
| ------------------------------------- | ------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lock_timeout`                        | 10 s    | `DB_LOCK_TIMEOUT_MS`                | A statement waiting longer for a row, table or advisory lock (`pg_advisory_xact_lock`) fails with SQLSTATE `55P03` ("canceling statement due to lock timeout") instead of hanging |
| `idle_in_transaction_session_timeout` | 60 s    | `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | A transaction idle that long between statements is ended: Postgres terminates the session (SQLSTATE `25P03`), rolls back and releases its locks; the pool reconnects              |

- **Longer waits opt in locally**: run `SET LOCAL lock_timeout = '...'` (or `SET LOCAL idle_in_transaction_session_timeout`) as the first statement of the transaction that needs it. A pool can also pass its own values in `createDatabase(url, { connection: { ... } })`; they replace the defaults key by key. Existing tighter bounds stay as they are: the knowledge indexer's job-row finish and lease heartbeat use `SET LOCAL lock_timeout = '5s'`, the rate-limit pool uses 1 s.
- **Network calls inside a transaction** must stay well under 60 s per gap (Moyasar calls time out at 10 s, Chatwoot at 5 s). Do not await a model call inside a transaction.
- **Not covered**: `drizzle-kit migrate` (connects through `drizzle.config.ts`) and the E2E helpers that call `postgres()` directly keep the server defaults. `db:seed` and the auth seed run through the pool and finish well inside both bounds; `db:reset` now fails after 10 s if another session holds a table lock, instead of waiting.
- **A `55P03` or `25P03` in the logs** means a transaction held a lock or sat open too long: find the holder in `pg_stat_activity` / `pg_locks` and fix the code path rather than raising the default.
- **Connection poolers**: startup parameters don't survive a transaction pooler. When `DATABASE_URL` is one (port 6543, or `pgbouncer=true`; `packages/db/src/url.ts`), none are sent, and `createDatabase` refuses a pool that asks for its own. Set the same defaults on the database role instead (`ALTER ROLE <app_role> SET lock_timeout = '10s'; ALTER ROLE <app_role> SET idle_in_transaction_session_timeout = '60s';`) and give `DATABASE_URL_UNPOOLED` a session or direct URL, used by the clients that need a session. Pools with a tighter bound (rate limiter, hosted chat lookup: `createTimedDatabase`) stay on the transaction pooler and set it with `SET LOCAL` in each transaction (`withStatementTimeouts`), because session slots are few (#1045). Setup: [Supabase runbook](runbooks/supabase-vercel.md). Any other PgBouncer rejects unknown startup parameters unless they are in `ignore_startup_parameters`, and then drops them: set the role defaults there too.

## 6. AI cost, margin and provider spend caps

The admin report **AI margins** (`/admin/margins`, API `GET /api/admin/margins?month=YYYY-MM`, platform admins only) shows, per workspace and UTC month: AI cost, WhatsApp fees, revenue, gross margin (USD) and margin percent, lowest margin first, with platform totals (issue #588). It reads recorded data only, never a provider API:

| Column        | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI cost       | `ai_cost_event.estimated_cost_usd` (every metered turn, embedding and utility call, USD from the model price table and `AI_MODEL_PRICES`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| WhatsApp fees | An **estimate**: delivered or read template messages on WhatsApp (`message.metadata.whatsappTemplate`) times a per-category rate (`WHATSAPP_TEMPLATE_FEES_USD`, default `marketing=0.0455,utility=0.0115,authentication=0.0115`). A template that was deleted is counted at the marketing rate. Service replies inside the 24h window are free under Meta's per-message pricing and are not counted. Check the rates against Meta's current rate card for the numbers' country.                                                                                                                                                                                                                 |
| Revenue       | Moyasar: `payment_attempt` amounts net of refunds; a plan period is spread evenly over its days (a yearly plan adds a twelfth a month), one-time payments and top-ups count in the month paid. Stripe, Lemon Squeezy, Polar (no amounts stored): the configured monthly plan price of each `active` or `canceled` `subscription` row, times the share of the month's days it was active (from creation or the trial's end to the period end, or to the period start when that period was refunded; `past_due`, `unpaid` and `paused` rows are left out); each succeeded `order` counts its price in the month it was bought. Per-seat and tiered variants have no single price and add nothing. |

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
3. **Per workspace (hard stop)**: each workspace's monthly AI spend cap (`workspace_abuse_config.monthly_spend_cap_usd`, else the plan default, `defaultMonthlySpendCapUsd` in `packages/billing/shared/src/config/entitlements.ts`). Reaching it pauses AI replies for that workspace until the next month or until the cap is raised.
4. **WhatsApp (Meta)**: template fees are billed by Meta to the WhatsApp Business Account's payment method; set a spending limit there. The report's WhatsApp column is an estimate to reconcile against Meta's invoice, not the invoice.

## 7. Customer health score

The admin page **Customer health** (`/admin/health`, API `GET /api/admin/health?level=at_risk|watch|healthy&limit=1-500`, platform admins only) scores every workspace from 0 to 100, riskiest first, with the reasons (issue #586). It reads recorded data only, never a provider API, and stores nothing; each signal is one platform-wide query through the per-workspace indexes.

Every workspace starts at 100 and loses each signal's points; the weights add up to 100, so the contributions always explain the score (`packages/api/src/modules/admin/health/calc.ts`):

| Signal (weight)           | Source                                                                                                                                                                                                                                                                | Points lost                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Activation (20)           | An AI reply with a citation (`message_source`), not a refusal: the funnel's activation (#352)                                                                                                                                                                         | 20 if never                                                                     |
| Weekly conversations (20) | Customer conversations (not the playground) started in the last 7 days, and the 7 before                                                                                                                                                                              | 20 if none; 10 if under 5, or at most half of a week of 5+                      |
| Passed on to team (15)    | Of the last 7 days' conversations, those a person took part in (#607's check); needs 5 conversations                                                                                                                                                                  | 15 at 50% or more; 8 at 25% or more                                             |
| Quota use (10)            | AI credits used this UTC month over the enforced limit (plan allowance plus unexpired credits)                                                                                                                                                                        | 10 at 100%; 5 at 80%                                                            |
| Last owner login (15)     | The newest sign-in or refresh of any owner's session (impersonated sessions left out)                                                                                                                                                                                 | 15 if over 30 days; 8 if over 14 days; 0 when no session is on record (unknown) |
| Failed payments (20)      | Moyasar attempts the gateway failed or rejected (not our own `invoice_create_failed`) or renewal invoices expired, failed or expired in 30 days and not paid since; failed orders not bought since; past-due or unpaid subscriptions not refunded or superseded later | 20 if any                                                                       |

Below 50 is **at risk**, below 75 **watch**, the rest **healthy**. A signed-out session is deleted and no durable last sign-in is stored, so an owner with no session on record is "unknown" and costs nothing (not "idle").

**Weekly digest**: the worker (`runHealthDigestLoop`, hourly; one worker at a time under a Postgres advisory lock) emails every verified platform admin the 10 riskiest stores that are not healthy, each with its score and the signals that cost it points, once per ISO week (UTC), in the first pass of the week. The week is claimed in `health_digest` before the email is sent and stamped `sent_at` after: if every send fails the claim is released and the next pass retries; a claim still unsent after 15 minutes is sent again (at least once). Email must be configured and `URL` set. A worker scoped to one workspace does not run it.

## 8. "A customer is waiting" email

The worker (`runHandoffEmailLoop`, every 30 seconds) emails the team when a built-in handoff has had no reply from a person for 5 minutes (`HANDOFF_EMAIL_DELAY_MS`, issue #1050). A reply, resolving the conversation or giving it back to the AI cancels the email. Taking the conversation over is not a reply, nor is a WhatsApp campaign message or a reply that failed to reach the customer. An appointment notice is one: only a staff action on the request sends it.

- **Who:** the assignee, else the team's members, else owners and admins; only verified members who are not banned. Each gets it in the language of their account (`user.locale`, set at sign-up and by the language switch, issue #1128), else their inbox language (Arabic or English), else their weekly report's, else the default. It names the AI agent and the workspace and links to the conversation, with no customer name or text.
- **Once:** the due time is stored on the handoff's own `system` message (`message.next_attempt_at`) and cleared before the send, so several workers, or a restart, never send it twice. A send the mail server refused for everyone, or that never got past connecting to it, is retried, 5 tries in all; so is a handoff whose email could not be prepared, without holding up the others. A send whose outcome is unknown (a stall once connected, a crash) is not.
- **Never:** playground chats, demo bots, child tickets, handoffs to an external help desk or Chatwoot (it alerts its own agents), handoffs over a day old, and conversations already waiting when this shipped.
- **Business hours:** it is sent at any hour. There is no setting to turn it off.
- **Needs:** email configured (`EMAIL_FROM`, `NODEMAILER_HOST`) and `URL` set on the worker. The log line `Handoff emails processed` counts emails: `sent`, `failed` and `skipped` (paid or left while the pass ran).

## 9. Welcome email

Auth sends it (`packages/auth/src/lib/welcome-email.ts`, issue #1059), not the worker.

- **When:** once per person, when their email address is first confirmed. Google, magic link and one-time code confirm it at sign-up.
- **Once:** an unconfirmed sign-up leaves a `verification` row, `welcome-email:<user id>`, for 30 days. The confirmation that deletes the row sends the email, so requests at the same moment send one.
- **Never:** guests, people with an open invitation to a workspace, accounts created or confirmed by an admin, accounts from before this shipped, and a later change of address.
- **If it fails:** sign-up goes on. The log says `Welcome email failed for user <id>`, or Better Auth's own background-task error. It is not sent again.
- **Needs:** email configured. The link uses `URL`, else the address of the request.

## 10. Trial-ending email

The worker (`runTrialEndingLoop`, hourly, issue #1065) emails the owners and admins of a workspace in the last 3 days of its trial: the date and what changes on the Free plan.

- **Who:** verified members who are not banned. Each gets it in their inbox language (Arabic or English), else their weekly report's, else the default. The date is in the workspace's time zone.
- **Once:** each email is claimed in `quota_notice` (period `trial:<user id>`) before the send, so several workers, or a restart, never send it twice. An address the mail server refused is tried again every hour until the trial ends, after the addresses that were not tried yet; the others are left alone.
- **Extended trial:** an end that moves but leaves 4 days or less sends nothing new. If more than 4 days are left, it is announced again 3 days before the new date.
- **Never:** a workspace that pays for a plan, canceled or was refunded (extra AI credits are not a plan), one whose trial already ended, and the demo workspace.
- **Needs:** email configured and `URL` set on the worker. The log line `Trial-ending email pass` counts emails: `sent`, `failed` and `skipped` (paid or left while the pass ran).
