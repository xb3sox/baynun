# Go-live runbook (public launch gate)

Purpose: the launch gate: every check, who does it, evidence.

**Issue:** #142 · **Epic:** #25 Launch · **Last reviewed:** 2026-12-15

> **Billing changed (2026-12-15, #839):** launch is a paid, invite-only beta on 2027-01-26, sold by Brngt LLC on **Stripe**. G14, G15 and G22 now gate Stripe; the Stripe setup steps come with #846. Moyasar, mada, ZATCA (G16) and the Saudi CR are after launch (#72, #73); the [Moyasar webhook](#moyasar-webhook) recipe is kept for then.

Public launch happens only when every row in the gate table is **pass** with an evidence link, except rows marked **post-launch** (deferred by an owner decision, see [DECISIONS.md](../DECISIONS.md)), which do not block launch. The [checklist](#checklist-steps-evidence-and-coverage) below gives, per gate: the command or console step, who does it, the evidence of done, what the repo already covers (with file links) and what is missing (with an issue link, or **owner to confirm** for infrastructure this repo cannot see).

**Where things stand (2026-12-12):**

- Staging on Google Cloud **me-central2 (Dammam)** exists **as code**: Terraform in [`infra/gcp/`](../../infra/gcp/README.md) and the `CD / Deploy staging` workflow ([`deploy-staging.yml`](../../.github/workflows/deploy-staging.yml)), merged in #667 and #668. It has **not been applied** to a real project: the latest workflow run ([49007512246](https://github.com/xb3sox/baynun/actions/runs/49007512246), 2026-12-12) passed its `Staging configured?` check and **skipped** the deploy, which it does while the repository variables from `terraform output github_variables` are missing.
- The owner chose a Saudi-region cloud for staging and production (#134, 2026-12-11). #135 (2026-12-10): a data region per merchant, KSA first; staging on me-central2; domain baynun.com. Production host, decided 2026-12-20 ([#135](https://github.com/xb3sox/baynun/issues/135#issuecomment-7893533380)): Supabase free and Vercel Hobby, in Ireland since 2026-12-24 ([#135](https://github.com/xb3sox/baynun/issues/135#issuecomment-8015737684)), set up with [supabase-vercel.md](supabase-vercel.md). The `infra/gcp` steps below describe the earlier Google Cloud plan.
- **Gap for G5:** Supabase free has no point-in-time recovery, so G5 (PITR, RPO under 1 h) cannot pass on that plan. Decided 2026-12-22 ([#135](https://github.com/xb3sox/baynun/issues/135#issuecomment-7958494434)): free for testing, then a paid plan with PITR before launch. **Owner to do:** the [upgrade](supabase-vercel.md#7-free-plan-limits), then the G5 restore drill.
- Every **Agent** code gap this runbook found is merged (2026-12-14): restore checks [#718](https://github.com/xb3sox/baynun/pull/718), alerts as code [#713](https://github.com/xb3sox/baynun/pull/713), worker JSON logs and heartbeat [#715](https://github.com/xb3sox/baynun/pull/715), worker error tracking [#766](https://github.com/xb3sox/baynun/pull/766), incident runbook [#711](https://github.com/xb3sox/baynun/pull/711), staging ZAP scan [#737](https://github.com/xb3sox/baynun/pull/737), multi-runner load test [#740](https://github.com/xb3sox/baynun/pull/740), production deploy [#744](https://github.com/xb3sox/baynun/pull/744); `severity:P0` / `severity:P1` labels created. What is left needs a running staging or the owner.
- No drill in this runbook has been executed yet. Every gate that needs a running host is **blocked-on-owner** until the owner steps in [`infra/gcp/README.md`](../../infra/gcp/README.md) (first-time apply, steps 1 to 8) are done.

Vectors live in Postgres with pgvector, so backing up Postgres backs up the vectors; there is no separate vector database. Chatwoot remains an optional integration.

**Scope note on #142:** the issue asks for "Sentry". The code ships PostHog as the selected error tracker and Sentry is not wired (see [Error tracking](#error-tracking)). G8 gates on PostHog; **owner to confirm** that substitution, or ask for Sentry to be wired as a separate change.

## Status legend

| Status                 | Meaning                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| **blocked-on-owner**   | Needs an owner decision, account, key, legal text, cloud access or a real phone number first. |
| **blocked-on-staging** | The owner side is not needed beyond a running staging; it can only be proven there.           |
| **owner to confirm**   | Depends on infrastructure or accounts this repo cannot see; the owner states the facts.       |
| **ready**              | Can be run and evidenced today, without staging or owner input.                               |
| **pass**               | Done, with the evidence link filled in. Only the item owner sets this.                        |

**Who** says who does the step: **Owner** = the product owner (human; holds the Google Cloud project, the DNS, the third-party accounts and keys). **Agent** = a coding agent working through this repo, `gh` and CI; it has no cloud credentials and never sees a secret value. **Owner → Agent** = the owner runs the console or `gcloud` step and pastes the output; the agent checks it against the pass criterion and fills in the evidence link.

## Gate table

| #   | Item                                  | Who           | Pass criterion                                                                                                                                                                                                                                                         | Status             | Evidence                                          |
| --- | ------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------- |
| G1  | Hosting, region, domain chosen        | Owner         | #135 closed: host + region recorded, DNS access, secrets in the host's secret manager; its Postgres offers **pgvector 0.8.0 or later** (#463)                                                                                                                          | blocked-on-owner   |                                                   |
| G2  | Staging + deploy pipeline             | Owner → Agent | `infra/gcp` applied for staging and production (README) and a `CD / Deploy staging` run plus an owner-approved `CD / Deploy production` run that **deployed** (not skipped) and passed the smoke test                                                                  | blocked-on-owner   |                                                   |
| G3  | Production-config guard passes        | Owner → Agent | Web build, web start and worker start succeed with `NODE_ENV=production` and the real secrets (guard: `packages/api/src/production-config.ts`); no `Invalid production configuration` line; the worker start's **pgvector 0.8.0** minimum check passes (#463)          | blocked-on-staging |                                                   |
| G4  | Migrations applied                    | Owner → Agent | The migrate job's log shows `(none)` under `Pending migrations:` and `pgvector: <version> (minimum 0.8.0)` ([recipe](#migrations))                                                                                                                                     | blocked-on-staging |                                                   |
| G5  | Postgres backup + timed restore drill | Owner → Agent | Backups and PITR are on (RPO < 1 h); a timed restore to a recent point finishes inside the RTO (30 min) and the [restore checks](#postgres-backup-and-restore-drill) pass                                                                                              | blocked-on-staging |                                                   |
| G6  | Bucket backup + restore drill         | Owner → Agent | Bucket versioning is on; one deleted test object is restored byte-identical and its knowledge source opens again ([recipe](#s3-bucket-backup-and-restore))                                                                                                             | blocked-on-staging |                                                   |
| G7  | `SECRETS_ENCRYPTION_KEY` escrowed     | Owner         | The key is stored outside the host (second secret store or offline) and its SHA-256 matches the one in Secret Manager. Without it, restored WhatsApp tokens and tool secrets cannot be decrypted and the audit chain's keyed hashes cannot be verified                 | blocked-on-owner   |                                                   |
| G8  | Error tracking on (PostHog)           | Owner → Agent | `NEXT_PUBLIC_POSTHOG_KEY` set at build and runtime; a browser, a server-side and a worker test error from staging all show up in PostHog error tracking; an alert rule routes to a human ([recipe](#error-tracking))                                                   | blocked-on-owner   |                                                   |
| G9  | Uptime alerts: health, ready, worker  | Owner         | External monitor polls `GET /api/health`, `GET /api/ready` and `GET /api/worker-health` every 1 min, alerts a human after 2 failures; a test alert was received for each ([recipe](#uptime-alerts))                                                                    | blocked-on-staging |                                                   |
| G10 | Worker running and alerting           | Owner → Agent | Worker pool running one instance; seeded work completes (a knowledge file indexes, a staged WhatsApp send leaves the outbox, with Moyasar a pending payment is reconciled); a forced worker error and a stopped worker each raise an alert ([recipe](#worker))         | blocked-on-staging |                                                   |
| G11 | Load test at target                   | Agent         | Proposed target met as **successful** (2xx) RPS per route: 50 RPS mixed for 10 min, 429 < 1 %, 5xx < 0.1 %, non-chat p95 < 500 ms; on the real model, chat first streamed text p95 < 800 ms and complete turn p95 < 3.5 s ([recipe](#load-test))                       | blocked-on-staging |                                                   |
| G12 | Security pass                         | Agent         | [Findings register](../audit/07-security-register.md) shows 0 open P0/P1 ([process](#security-findings-process)), including a staging scan; `pnpm audit:deps` green on the release commit                                                                              | blocked-on-staging |                                                   |
| G13 | Accessibility pass                    | Agent + Owner | The manual checklist in [Accessibility pass](#accessibility-pass) done in ar and en; no open `accessibility` issue titled `[P0]` or `[P1]`                                                                                                                             | ready              |                                                   |
| G14 | Stripe live keys and pricing          | Owner         | Stripe live keys and webhook secret of Brngt LLC stored as deployment secrets; SAR and USD prices approved (#839, #350); Stripe selected in code (#846)                                                                                                                | blocked-on-owner   |                                                   |
| G15 | Stripe test-mode run                  | Owner → Agent | On staging with Stripe test keys: webhook verified, one test payment activates the plan, one refund reflected in billing status (#839)                                                                                                                                 | blocked-on-staging |                                                   |
| G22 | Stripe production webhook verified    | Owner         | With live keys: webhook URL registered in Stripe; one real low-value card payment on production, then refunded (#839)                                                                                                                                                  | blocked-on-owner   |                                                   |
| G23 | Public status page                    | Owner         | A status page on its own domain (e.g. `status.<domain>`) shows the G9 monitors; linked from the footer and help center (#353); one test incident posted and resolved ([recipe](#status-page-and-on-call))                                                              | blocked-on-owner   |                                                   |
| G24 | On-call and support contact           | Owner         | Named on-call person and backup for launch week (2027-01-26 → 2027-02-08) receive G8/G9/G10 alerts on phone; support inbox answers within 4 h in KSA business hours ([recipe](#status-page-and-on-call))                                                               | blocked-on-owner   |                                                   |
| G25 | Email deliverability                  | Owner → Agent | SPF, DKIM and DMARC published for the sending domain (`EMAIL_FROM`); one Arabic and one English template each score at least 9/10 on a mail tester                                                                                                                     | blocked-on-owner   |                                                   |
| G26 | Incident response runbook             | Agent         | [`incident-response.md`](incident-response.md) merged: severity levels, AR/EN customer messages, PDPL breach notice to SDAIA within 72 h, postmortem template (#705)                                                                                                   | ready              | [#711](https://github.com/xb3sox/baynun/pull/711) |
| G27 | External pentest or staging scan      | Owner / Agent | Owner picks: a vendor pentest report, or the documented staging scan (#704); either way 0 open High findings, each finding added to the register                                                                                                                       | blocked-on-owner   |                                                   |
| G16 | ZATCA seller profile configured       | Owner         | **After launch** (#73, #839). Seller details supplied (#73, #130); all required `ZATCA_SELLER_*` set on web and worker; `/admin` shows invoicing on; one invoice reviewed by an accountant (`docs/OPERATIONS.md` section 3)                                            | post-launch        |                                                   |
| G17 | Legal pages counsel-approved          | Owner         | #118 closed: signed AR + EN privacy, terms, refund, cookie, DPA texts published                                                                                                                                                                                        | blocked-on-owner   |                                                   |
| G18 | Production LLM and embeddings         | Owner         | #136 closed: provider picked by the Arabic eval bake-off; `AI_CHAT_PROVIDER` / `AI_EMBEDDING_PROVIDER` chosen and keys supplied (or `offline` chosen on purpose)                                                                                                       | blocked-on-owner   |                                                   |
| G19 | WhatsApp production acceptance        | Owner         | #140 closed: real-number loop recorded (inbound, AI reply, takeover, staff reply, resume AI, delivery receipts), a template sent outside the 24 h window, customer connect and revoke flow documented and tested, Meta app review and business verification (#68) done | blocked-on-owner   |                                                   |
| G20 | Launch journey green                  | Agent         | The launch journey E2E (#133, `apps/web/e2e`) is green on the release commit in CI, and one manual run of the same journey passes on staging                                                                                                                           | blocked-on-staging |                                                   |
| G21 | Rollback plan rehearsed               | Owner → Agent | One rollback to the previous release done on staging and timed ([plan](#rollback-plan))                                                                                                                                                                                | blocked-on-staging |                                                   |

## Checklist: steps, evidence and coverage

Resource names follow `infra/gcp` (`baynun-<environment>-*`); the commands use staging (`baynun-staging-*`, region `me-central2`). Set `PROJECT_ID` first. Paste command output as the evidence, never a secret value.

### G1 Hosting, region, domain

- **Do (Owner):** close #135 with the production project, region and domain. Confirm Cloud Run services, **worker pools** and jobs, Cloud SQL and Certificate Manager are offered in me-central2 (`infra/gcp/README.md`, "Before you start").
- **Evidence:** the #135 closing comment.
- **Repo covers:** region default `me-central2` and per-environment naming in [`infra/gcp/variables.tf`](../../infra/gcp/variables.tf); pgvector minimum enforced by the migrate job ([`infra/gcp/run.tf`](../../infra/gcp/run.tf)) and `db:status` (`packages/db/src/pgvector.ts`).
- **Missing:** worker-pool availability in me-central2: **owner to confirm**. Production is as code (`infra/gcp/production.tfvars.example`, `deploy-production.yml`) but not applied.

### G2 Staging + deploy pipeline

- **Do (Owner):** `infra/gcp/README.md` "First-time apply", steps 1 to 8 (state bucket, two applies, DB user, HMAC key, secret values, DNS, GitHub `staging` environment and variables). Then `infra/gcp/README.md` "Production" in the production project (`Production` environment with the owner as required reviewer, `PRODUCTION_*` variables). **Do (Agent):** after the owner says it is done, open the latest `CD / Deploy staging` run and check that the `🚀 Deploy staging` job ran (not `skipped`) and its smoke step passed; then the owner runs `CD / Deploy production` with that run's commit SHA and approves it, and the agent checks the same for `🚀 Deploy production`.
- **Evidence:** both run links with their job summaries (web revision, digests); `gcloud certificate-manager certificates describe baynun-<env>-web --location me-central2` showing `ACTIVE` in each project.
- **Repo covers:** [`infra/gcp/`](../../infra/gcp/README.md), [`deploy-staging.yml`](../../.github/workflows/deploy-staging.yml), [`deploy-production.yml`](../../.github/workflows/deploy-production.yml) (manual, `Production` approval, staging-deployed SHA only), smoke action [`tooling/github/smoke`](../../tooling/github/smoke), [`deploy.md`](deploy.md#production-on-gcp).
- **Missing:** not applied (owner). `.terraform.lock.hcl` to commit from the first real `terraform init` (Agent, after the owner shares it).

### G3 Production-config guard

- **Do (Owner → Agent):** after the first deploy, `gcloud logging read 'resource.type=~"^cloud_run" AND textPayload:"Invalid production configuration"' --project "$PROJECT_ID" --freshness 1d --limit 5`.
- **Evidence:** empty output, plus the deploy run link (the web revision became ready and the worker deployed).
- **Repo covers:** `packages/api/src/production-config.ts`; the web build in `deploy-staging.yml` runs the guard with throwaway secrets.
- **Missing:** nothing in code.

### G4 Migrations applied

- **Do (Owner → Agent):** `gcloud run jobs executions list --job baynun-staging-migrate --region me-central2 --limit 1`, then read that execution's log (`gcloud logging read 'resource.type="cloud_run_job" AND resource.labels.job_name="baynun-staging-migrate"' --limit 50`).
- **Evidence:** the log lines `Pending migrations:` / `(none)` and `pgvector: <version> (minimum 0.8.0)`.
- **Repo covers:** the migrate job fails on pending migrations or old pgvector ([`infra/gcp/run.tf`](../../infra/gcp/run.tf)); [Migrations](#migrations) below for manual releases.
- **Missing:** nothing in code.

### G5 Postgres backup + timed restore drill

- **Do (Owner):**
  1. `gcloud sql instances describe baynun-staging-db --format='yaml(settings.backupConfiguration)'`: `enabled: true`, `pointInTimeRecoveryEnabled: true`.
  2. `gcloud sql backups list --instance baynun-staging-db --limit 3`: a successful backup from the last 24 h.
  3. Timed point-in-time clone (a **new** instance; never restore over the source): `time gcloud sql instances clone baynun-staging-db baynun-staging-drill-$(date +%Y%m%d) --point-in-time "<UTC time, 15 min ago, RFC 3339>"`.
  4. Run the [restore checks](#postgres-backup-and-restore-drill) against the clone. Cloud SQL has no public IP, so they run from inside the VPC (a one-off Cloud Run job from the `migrate` image with the clone's `DATABASE_URL`, or a VM in the VPC): **owner to confirm** which.
  5. Delete the clone: `gcloud sql instances delete baynun-staging-drill-<date>`.
- **Evidence:** outputs of 1 and 2, the `time` line of 3 (RTO < 30 min, plus the time to a working app), the check outputs of 4, the delete of 5.
- **Repo covers:** daily backups (7 kept), PITR (7 days of logs), backups in me-central2: [`infra/gcp/main.tf`](../../infra/gcp/main.tf) (`backup_configuration`); checks in the recipe below.
- **Repo covers (checks):** `pnpm --filter @workspace/db restore:check` ([`restore-check.ts`](../../packages/db/src/scripts/restore-check.ts), [#718](https://github.com/xb3sox/baynun/pull/718)), read-only, exits 0 only when all pass.
- **Missing:** the drill itself (owner, needs staging). Production retention: 14 daily backups and 7 days of PITR in `infra/gcp/production.tfvars.example`; **owner to confirm**.

### G6 Bucket backup + restore drill

- **Do (Owner):** `gcloud storage buckets describe gs://<bucket> --format='value(versioning_enabled)'` prints `True`; then the [GCS steps](#s3-bucket-backup-and-restore) below on the **staging** bucket.
- **Evidence:** the describe output; the object's MD5 before delete and after restore (`gcloud storage objects describe gs://<bucket>/<key> --format='value(md5_hash)'`); a screenshot of the knowledge source opening; the restore time.
- **Repo covers:** versioning and 30-day noncurrent-version retention in [`infra/gcp/main.tf`](../../infra/gcp/main.tf) (`google_storage_bucket.files`). 30 days covers the 7-day database recovery window.
- **Missing:** the drill itself (owner, needs staging). The referenced-object check is in `restore:check` ([#718](https://github.com/xb3sox/baynun/pull/718)).

### G7 `SECRETS_ENCRYPTION_KEY` escrowed

- **Do (Owner):** store a copy outside Google Cloud (password manager vault or offline). Compare hashes only: `gcloud secrets versions access latest --secret staging-SECRETS_ENCRYPTION_KEY | sha256sum` and the same `sha256sum` of the escrowed copy.
- **Evidence:** where it is kept (no value), the date, and "hashes match". Repeat for production.
- **Repo covers:** the secret exists in [`infra/gcp/secrets.tf`](../../infra/gcp/secrets.tf); its role is documented in [`deploy.md`](deploy.md) (Environment).
- **Missing:** owner only.

### G8 Error tracking

- **Do (Owner):** create the PostHog project (region per #135), put `NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST` in `web_env` of `staging.tfvars`, `terraform apply`, run the deploy workflow (the key is baked in at build). **Do (Agent or Owner):** the browser and server test errors in [Error tracking](#error-tracking); the owner creates the alert rule.
- **Evidence:** links to the two errors in PostHog and the alert rule; the alert notification.
- **Repo covers:** `packages/monitoring/web/src/providers/index.ts` (PostHog selected), `apps/web/instrumentation.ts`, `packages/api/src/utils/on-error.ts`.
- **Repo covers (worker):** worker error lines go to PostHog ([`apps/worker/src/error-tracking.ts`](../../apps/worker/src/error-tracking.ts), [#766](https://github.com/xb3sox/baynun/pull/766)).
- **Missing:** the PostHog project and key (owner). PostHog instead of Sentry: **owner to confirm**.

### G9 Uptime alerts

- **Do (Owner):** in Cloud Monitoring (Uptime checks) or an external uptime service: checks on `https://<domain>/api/health`, `https://<domain>/api/ready` and `https://<domain>/api/worker-health`, every 1 min, alert after 2 failures to a phone and an email. Test: for `/api/health`, point a temporary check at a wrong path; for the other two, see [Uptime alerts](#uptime-alerts).
- **Evidence:** screenshot or `gcloud monitoring uptime list-configs` output; the three test notifications as received.
- **Repo covers:** the endpoints (`packages/api/src/monitor.ts`); the deploy smoke test checks `/api/health` and `/api/ready` after every deploy.
- **Repo covers (alerts):** uptime checks and alert policies as Terraform in [`infra/gcp/monitoring.tf`](../../infra/gcp/monitoring.tf) ([#713](https://github.com/xb3sox/baynun/pull/713)).
- **Missing:** `alert_emails` / `alert_sms` set and applied, and the three test alerts received (owner).

### G10 Worker

- **Do (Owner → Agent):** `gcloud run worker-pools describe baynun-staging-worker --region me-central2` (one instance, latest image); the job checks in [Worker](#worker); one alert test for a worker error line and one for a stopped worker.
- **Evidence:** describe output; the indexed knowledge source, the outbox row sent, the reconciled payment's audit row; the two alert notifications.
- **Repo covers:** the worker pool ([`infra/gcp/run.tf`](../../infra/gcp/run.tf)), `WORKER_DRAIN_MS=8000` ([`infra/gcp/main.tf`](../../infra/gcp/main.tf)), the error log lines listed in [Worker](#worker).
- **Repo covers (liveness):** JSON logs with severity and a heartbeat line ([#715](https://github.com/xb3sox/baynun/pull/715)); worker error and missing-heartbeat alerts in [`infra/gcp/monitoring.tf`](../../infra/gcp/monitoring.tf) ([#713](https://github.com/xb3sox/baynun/pull/713)).
- **Missing:** the run on staging (owner). Whether worker pools expose an instance or restart metric to alert on: **owner to confirm**.

### G11 Load test

- **Do (Agent):** [Load test](#load-test), against staging only, from 15 or more source IPs.
- **Evidence:** the merged report (`g11-offline.json` and the real-model one) and Cloud SQL CPU and connections during the run (Owner: Cloud SQL, Monitoring tab screenshot).
- **Repo covers:** `pnpm load-test` ([`tooling/scripts/src/load-test.mjs`](../../tooling/scripts/src/load-test.mjs)) with the merge step and the G11 verdict; the `Load test / staging (G11)` workflow ([`.github/workflows/load-test-staging.yml`](../../.github/workflows/load-test-staging.yml)) that runs it from many runners at once ([recipe](#from-github-actions)); `TRUSTED_PROXY_PROVIDER=gcp-lb` so rate limits see client IPs.
- **Missing:** a run against staging (needs #134); the workflow exists ([#740](https://github.com/xb3sox/baynun/pull/740)). Real-model run needs #136 and a provider spend cap (Owner).

### G12 Security pass

- **Do (Agent):** on the release commit: `pnpm audit:deps`; `gh issue list -R xb3sox/baynun --state open --label security`; update [the register](../audit/07-security-register.md) (its summary is as of 2026-12-08; #459 has since closed); add the staging scan's findings (G27).
- **Evidence:** the command outputs (on 2026-12-12 the open `security` list is empty), the updated register commit.
- **Repo covers:** register, `pnpm audit:deps` in `tests.yml`, weekly `advisories.yml`, the [staging scan](#staging-security-scan-zap) (`security-scan-staging.yml`).
- **Missing:** a staging scan run (needs staging, #134; workflow from [#737](https://github.com/xb3sox/baynun/pull/737)). Severity labels `severity:P0` / `severity:P1` exist (created 2026-12-14); open `security` issues on 2026-12-14: 0.

### G13 Accessibility pass

- **Do (Agent):** take the `CI / E2E` run of the release commit (axe WCAG 2.2 A/AA on every route, ar and en, light and dark, 375 and 1440: `docs/QUALITY_GATES.md` §3.5); keyboard-only pass of the pages in [Accessibility pass](#accessibility-pass). **Do (Owner):** the screen-reader pass (NVDA or VoiceOver).
- **Evidence:** the CI run link; a list of pages × locales × tools checked; `gh issue list -R xb3sox/baynun --state open --label accessibility --json title --jq '.[].title' | grep -E '^\[P[01]\]'` prints nothing.
- **Repo covers:** `apps/web/e2e/specs/a11y.spec.ts`, `a11y.authenticated.spec.ts`, `keyboard-tasks.spec.ts`, `keyboard-tasks.authenticated.spec.ts`, `.github/workflows/e2e-web.yml`.
- **Keyboard part, 2026-12-23:** passed in Chrome, Firefox and Safari's engine (WebKit) at 375 and 1440 px ([run 51297717267](https://github.com/xb3sox/baynun/actions/runs/51297717267)). Tab through the public and dashboard routes then listed in `apps/web/e2e/routes.ts` (15 more were added after this run, so it does not cover them) in ar and en (Safari's ar 375 px public walk passed on retry, after the browser closed); sign-in, sign-up and an inbox reply with the keyboard alone in ar and en; widget chat with the keyboard alone in en, on a stubbed API. No open `[P0]` or `[P1]` accessibility issue that day. Repeat with the release commit's run.
- **Automated part, 2026-12-24:** passed in Chrome, Firefox and WebKit on `main` at 249cbde2 ([run 51464203816](https://github.com/xb3sox/baynun/actions/runs/51464203816); one Safari job was rerun after its browser install hung). axe and the Tab walk, in ar and en, light and dark (axe), 375 and 1440 px, on every route now in `apps/web/e2e/routes.ts`. That adds, since the keyboard run above: the 15 routes from [#1008](https://github.com/xb3sox/baynun/pull/1008), the admin pages, a help center and one article, shared demo links, the invoice page (not-found state only; Stripe sends its own invoices) and the home waitlist form ([#1015](https://github.com/xb3sox/baynun/pull/1015)). Repeat with the release commit's run.
- **Missing:** the general not-found page, the flagged-off competitor pages and the other blog and docs articles (one of each is checked) get no axe check or Tab walk (**agent**); the owner's screen-reader pass on sign-in, widget chat and inbox reply.

### G14, G16, G17, G18, G19, G22 Owner decisions and accounts

- **Do (Owner):** close #839 (Stripe live keys, prices), #118 (legal), #136 (AI providers), #140 and #68 (WhatsApp); then the Stripe webhook and live payment (G22). #72 and #73 / #130 (Moyasar, ZATCA) are after launch.
- **Evidence:** the closed issues; for G22, a screenshot of the verified webhook and the redeploy without `MOYASAR_LOG_WEBHOOK_VERIFICATION_CODE`.
- **Repo covers:** the production guard checks every one of these settings (`packages/api/src/production-config.ts`); secrets exist in [`infra/gcp/secrets.tf`](../../infra/gcp/secrets.tf).
- **Missing:** owner only.

#### Stripe prices to create (#902)

Checkout finds each price by its `lookup_key`, which is the catalog variant id (`packages/billing/shared/src/config/index.ts`). Create one recurring price per row in test mode and live mode, under the plan's product, with that lookup key. Annual = 10 x monthly. USD prices get no tax (Brngt LLC is not VAT-registered); SAR prices are before 15% VAT.

| Lookup key          | Amount     | Interval |
| ------------------- | ---------- | -------- |
| `starter-month-usd` | 39.00 USD  | month    |
| `starter-year-usd`  | 390.00 USD | year     |
| `growth-month-usd`  | 119.00 USD | month    |
| `growth-year-usd`   | 1,190 USD  | year     |
| `starter-month-sar` | 149.00 SAR | month    |
| `starter-year-sar`  | 1,490 SAR  | year     |
| `growth-month-sar`  | 449.00 SAR | month    |
| `growth-year-sar`   | 4,490 SAR  | year     |

Free (`free-month-sar`, `free-month-usd`) needs no Stripe price. Visitors see USD outside Saudi Arabia and SAR inside, by the trusted proxy's country header (`TRUSTED_PROXY_PROVIDER`); with no trusted header they see SAR, and either can switch by hand. Tests and CI never call Stripe.

#### Stripe coupons to create (Founding-50, #942)

Checkout applies the Founding-50 offer by coupon id, one per paid plan; without it, an eligible store's checkout fails. Create both in test mode and live mode (Products → Coupons, or `stripe coupons create`):

| ID (exact; set by hand) | Applies to (products) |
| ----------------------- | --------------------- |
| `founding-50-starter`   | Starter product only  |
| `founding-50-growth`    | Growth product only   |

Both: percentage discount `50` % off; duration multiple months (`repeating`), `24`; no redemption limits (the app caps seats at 50). The product restriction keeps the seat locked to its plan: after a plan change in the portal, the coupon no longer discounts the new plan.

No promotion code is needed: the app attaches the coupon only to checkouts of stores holding a Founding-50 seat (`FOUNDING_OFFER` in `packages/billing/shared/src/config/index.ts`). Keep its terms equal to `FOUNDING_OFFER`.

The Stripe webhook endpoint (`/api/billing/webhook/stripe`) must send, besides the subscription and `checkout.session.completed` events: `checkout.session.async_payment_succeeded` (delayed payments start the seat), `invoice.paid`, and `refund.created`, `refund.updated` and `refund.failed` (refunds show in billing status, #980). On a paid founding invoice whose period ends after the seat's 24 months (a monthly → yearly switch late in the window, or a yearly renewal crossing it), the app bills back the discount on the time past month 24 on a new invoice and removes the coupon, so no time after month 24 stays discounted.

Also set, in test and live mode (#980):

- **Webhook API version:** create the endpoint with version `2026-07-29.dahlia`, the one the installed `stripe` package uses (`node_modules/stripe/cjs/apiVersion.js`). Events in an older version have another shape. Change it together with the package.
- **Customer portal:** turn on subscription cancellation. A refunded customer cancels there before choosing a plan again or deleting the workspace.

### G15 Stripe test-mode run

- **Do (Owner):** add Stripe test keys as secret versions; register the staging webhook. **Do (Agent):** the payment and refund checks from #839 (SQL run by the Owner inside the VPC, as in G5).
- **Evidence:** the audit rows (`source` = `webhook` and `reconcile`) and credit notes.
- **Repo covers:** `packages/billing/web/src/providers/selected.ts`, the webhook route, worker reconciliation (#141).
- **Missing:** nothing in code.

### G20 Launch journey

- **Do (Agent):** the `CI / E2E` run on the release commit; one manual run of the same journey on staging.
- **Evidence:** run link; a short screen recording or screenshots of the manual run.
- **Repo covers:** `apps/web/e2e` (#133).
- **Missing:** nothing in code.

### G21 Rollback rehearsed

- **Do (Owner):** see [Rollback plan](#rollback-plan): on staging, time `gcloud run services update-traffic baynun-staging-web --region me-central2 --to-revisions <previous-revision>=100` plus `gcloud run worker-pools deploy baynun-staging-worker --region me-central2 --image <previous-worker-image>`, then the smoke checks.
- **Evidence:** commands, timings and `curl -fsS https://<domain>/api/ready` after the rollback.
- **Repo covers:** automatic rollback on a failed deploy in [`deploy-staging.yml`](../../.github/workflows/deploy-staging.yml) and [`deploy-production.yml`](../../.github/workflows/deploy-production.yml) (`⏪ Roll back`, the same step); Artifact Registry keeps the last 10 images ([`infra/gcp/main.tf`](../../infra/gcp/main.tf)). Production rollback by hand: the same commands on `baynun-production-*` ([`deploy.md`](deploy.md#production-on-gcp)).
- **Missing:** nothing in code; the rehearsal on staging (owner).

### G23, G24 Status page and on-call

- **Do (Owner):** pick the status page service and the on-call person and backup; route G8, G9 and G10 alerts to both.
- **Evidence:** the status page URL with one resolved test incident; the names (in the private on-call doc, not this repo) and a received test page.
- **Repo covers:** [Status page and on-call](#status-page-and-on-call), [support playbook](support-playbook.md).
- **Missing:** owner only; the incident runbook is G26 ([#711](https://github.com/xb3sox/baynun/pull/711)).

### G25 Email deliverability

- **Do (Owner):** publish SPF, DKIM and DMARC for the `EMAIL_FROM` domain at the mail provider and the DNS host. **Do (Agent):** `dig +short TXT <domain>` (SPF `v=spf1`), `dig +short TXT _dmarc.<domain>` (`v=DMARC1`), `dig +short TXT <selector>._domainkey.<domain>` (selector from the owner); send one Arabic and one English template from staging to a mail tester.
- **Evidence:** the three `dig` outputs; the two mail-tester scores (9/10 or more).
- **Repo covers:** exact records, `dig` checks, DMARC rollout and the mail-tester steps in [`email-dns.md`](email-dns.md); templates in `packages/email/src/templates/`, SMTP settings in [`deploy.md`](deploy.md) (Environment).
- **DNS, 2026-12-23:** published for Resend on `baynun.com`: DKIM at `resend._domainkey`, SPF on `send` (through its CNAME), DMARC `v=DMARC1; p=none;`.
- **Missing:** a `rua=mailto:` address in the DMARC record (**owner**); without it no reports arrive, so the [DMARC rollout](email-dns.md#dmarc-rollout) cannot move past `p=none`. The two mail-tester scores, which need staging.

### G26 Incident response runbook

- **Do (Agent):** [`incident-response.md`](incident-response.md) (#705): SEV1 to SEV3, roles and escalation, first-hour commands, AR/EN customer messages, PDPL breach process, postmortem template.
- **Evidence:** [#711](https://github.com/xb3sox/baynun/pull/711) (merged).
- **Missing:** on-call names and counsel's breach wording (#118): **owner to confirm**.

### G27 Pentest or staging scan

- **Do (Owner):** decide vendor pentest or documented scan. **Do (Agent):** for the scan, follow [Staging security scan (ZAP)](#staging-security-scan-zap) and add each finding to the register.
- **Evidence:** the report (vendor PDF, or the scan run and artifact link) and the register commit with 0 open High.
- **Repo covers:** `.github/workflows/security-scan-staging.yml`, `tooling/zap/rules.tsv`.
- **Missing:** a run on staging (needs #134); the vendor choice is the owner's.

## Recipes

Every script, variable, route and file named below exists in this repo. Commands that need a host are **not executed** yet; record the real output as the evidence link.

### Migrations

On a deploy host, `DATABASE_URL` comes from the host's secret store; locally, `pnpm with-env` loads it from `.env`. The `CI / Publish db` workflow (`.github/workflows/publish-db.yml`) runs `db:check` and `db:migrate` with `DATABASE_URL` from the `Production` environment secret.

```bash
# DATABASE_URL must point at the target database (print the host, never the password)
pnpm --filter @workspace/db db:check
pnpm --filter @workspace/db db:migrate
pnpm --filter @workspace/db db:status   # under "Pending migrations:" expect "(none)"; then "pgvector: <version> (minimum 0.8.0)"
```

`db:status` exits 0 even when migrations are pending, so the evidence is its printed output, not its exit code. It exits 1 when the `vector` extension is missing or older than **pgvector 0.8.0** (`extversion` in `pg_extension`, `packages/db/src/pgvector.ts`), and the message says how to fix it: upgrade pgvector on the server, then run `ALTER EXTENSION vector UPDATE;` in the database.

Migrations are forward-only (drizzle has no down migrations). Apply them **before** starting the new web and worker images. Most are additive, but not all: earlier ones dropped or renamed columns (for example `0009_natural_mastermind.sql`, `0014_wonderful_the_order.sql`). Before each release, read the new migration files and confirm the previous image still works on the new schema; if it does not, a code rollback also needs a database restore (see [Rollback plan](#rollback-plan)).

### Postgres backup and restore drill

Targets from `docs/BACKUP_AND_RESTORE.md`: RPO < 1 h, RTO < 30 min. A nightly logical dump alone gives an RPO of up to 24 h: meeting 1 h needs the host's point-in-time recovery (WAL archiving) or managed backups. G5 evidence therefore has two parts: the configured backup schedule or PITR setting (screenshot or config), and a timed restore to a recent point using that mechanism.

**On Google Cloud (staging):** Cloud SQL takes a daily backup at 23:00 UTC (7 kept) and keeps 7 days of transaction logs for point-in-time recovery, in me-central2 (`infra/gcp/main.tf`). The drill is a point-in-time **clone** into a new instance (steps in [G5](#g5-postgres-backup--timed-restore-drill)): the clone keeps the users, owners, grants and the `vector` extension, so the role setup below is not needed, and the checks below run against it from inside the VPC. The production guard, owners and triggers are the same as on any host.

The `pg_dump` drill below is the host-independent fallback (and the way to take a copy out of Google Cloud): it proves the restore path, not the RPO.

Backup (custom format, from any machine with the Postgres 18 client tools). Run the count queries from the checks below on the source right after the dump finishes and keep them with the dump; on a busy database they are close to, not identical with, the dump's snapshot, so compare with a small tolerance on fast-moving tables:

```bash
# source URL without a password; the password comes from a protected ~/.pgpass (chmod 600) or PGPASSFILE
SOURCE_URL="postgresql://<backup-role>@<production-db-host>:5432/<database>"
DUMP_FILE="baynun_$(date +%Y%m%d_%H%M%S).dump"
pg_dump --format=custom --file="$DUMP_FILE" "$SOURCE_URL"
```

Timed restore into a **new, uniquely named** database on a **separate, isolated restore server** running the same image as production (`pgvector/pgvector:pg18`, see `docker-compose.yml`). Never use the production server for the drill. First create the application role(s) on the restore server with the same names as in production, so the restore keeps the original owners and grants. `vector` is not a trusted extension, so a superuser creates the database and the extension and runs the restore (the dump's own `CREATE EXTENSION IF NOT EXISTS` then does nothing):

```bash
set -euo pipefail   # stop at the first failure, e.g. when the database name already exists
# psql, createdb and pg_restore read passwords from ~/.pgpass / PGPASSFILE, never from the URL or the command line
ADMIN_URL="postgresql://<superuser>@<isolated-restore-host>:5432"   # never the production server
RESTORE_DB="baynun_restore_$(date +%Y%m%d_%H%M%S)"
RESTORE_URL="$ADMIN_URL/$RESTORE_DB"
createdb --maintenance-db="$ADMIN_URL/postgres" "$RESTORE_DB"
psql "$RESTORE_URL" -v ON_ERROR_STOP=1 -c "CREATE EXTENSION vector;"
# no --no-owner / --no-privileges: production owners and grants are recreated
time pg_restore --exit-on-error --dbname="$RESTORE_URL" "$DUMP_FILE"
```

Then confirm the application role can use it (both must succeed while connected **as the application role**, not the superuser):

```bash
APP_URL="postgresql://<app-role>@<isolated-restore-host>:5432/$RESTORE_DB"   # psql: password from ~/.pgpass
psql "$APP_URL" -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM organization;"
# db:status and the app use Postgres.js, which ignores ~/.pgpass: load the app role's full
# DATABASE_URL (with password) from the secret store into the environment, never type it
pnpm --filter @workspace/db db:status
```

Rules:

- Restore the whole dump (schema + data) into an empty database. Do **not** use `--data-only` into an existing schema: the `tax_invoice_line_with_invoice` trigger (migration `0038_tax_invoice.sql`) rejects invoice lines inserted after their invoice's transaction, which a data-only load does. A full restore creates the triggers after the data, so it works.
- The target server must have the `vector` extension available (the pgvector image has it); the dump recreates it (first created in `0016_tearful_power_man.sql`).
- The restored copy holds real customer data: restrict access to it and to the escrowed key, and delete it after the drill.

Checks after the restore: one read-only command (#703) that exits 0 only when every check passes. Paste its output as evidence:

```bash
# same secret-store DATABASE_URL as above, plus the S3_* settings of the restored (drill) bucket
pnpm --filter @workspace/db restore:check
```

It checks, without writing to the database or the bucket (its connection is read-only):

- no pending migrations, and pgvector 0.8.0 or later (the `db:status` logic);
- the five append-only triggers exist and are enabled: `tax_invoice_append_only`, `tax_invoice_line_append_only`, `tax_invoice_line_with_invoice`, `tax_credit_note_append_only`, `audit_event_append_only`;
- every non-null `data_source.storage_path` and `message_attachment.storage_path` is in the bucket (paged `ListObjectsV2` per top-level folder, not one request per row); it prints the count checked and every missing key. A key referenced only by a `pending` knowledge source (an upload that was abandoned before the file arrived) is printed as a warning and does not fail the check; any other missing key does;
- row counts for `organization`, `tax_invoice` and `audit_event` (compare with the counts kept with the dump).

It never prints the connection string or keys. On GCP, Cloud SQL has no public IP, so run it as a one-off Cloud Run job in the VPC from the migrate image (the worker Dockerfile's `migrate` target, which holds `packages/db` and its dependencies), with the **restore copy's** `DATABASE_URL` and the drill bucket's credentials in their own Secret Manager secrets (never the production ones, never on the command line):

```bash
gcloud run jobs deploy baynun-staging-restore-check \
  --region="$REGION" --image="$MIGRATE_IMAGE" \
  --service-account="<a runtime account that can read only the secrets below>" \
  --network=baynun-staging --subnet=baynun-staging-run --vpc-egress=private-ranges-only \
  --max-retries=0 --task-timeout=900s \
  --command=node --args=--import,tsx,src/scripts/restore-check.ts \
  --set-env-vars=S3_BUCKET="$DRILL_BUCKET",S3_ENDPOINT=https://storage.googleapis.com,S3_REGION=auto \
  --set-secrets=DATABASE_URL=restore-check-database-url:latest,S3_ACCESS_KEY_ID=restore-check-s3-key-id:latest,S3_SECRET_ACCESS_KEY=restore-check-s3-secret:latest
gcloud run jobs execute baynun-staging-restore-check --region="$REGION" --wait   # fails when the check fails
```

Locally or from any host that reaches the database, the same image runs it with `docker run --rm -e DATABASE_URL -e S3_BUCKET -e S3_ENDPOINT -e S3_REGION -e S3_ACCESS_KEY_ID -e S3_SECRET_ACCESS_KEY <migrate-image> node --import tsx src/scripts/restore-check.ts`.

Then start a staging web instance against the restored database, with the app role's full `DATABASE_URL` (password included) injected from the secret store, since the app does not read `~/.pgpass`. With the escrowed key, the restored database's stored tool secrets and WhatsApp tokens become usable, and the tool executor can send them to external URLs, so first: make the instance reachable only by the drill operators (no public DNS; VPN or an IP allowlist), and block its outbound network traffic except to the restore database and the drill bucket. It must also be **isolated from production integrations**: no live Moyasar, WhatsApp or email keys, the worker stopped, and **no production S3 credentials**. Before starting it, copy the objects into a separate drill bucket and point `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` at that bucket, with credentials that can reach only that bucket. Use the escrowed `SECRETS_ENCRYPTION_KEY` (G7). Sign in, open a conversation and a knowledge source, and, signed in as an owner of a workspace with audit events, call `GET /api/organizations/<workspaceId>/audit/verify`: a valid chain proves the key matches (the audit hashes are keyed from `SECRETS_ENCRYPTION_KEY`, as is the vault for WhatsApp tokens and tool secrets). Record: dump size, restore wall-clock time, total time to a working app.

### S3 bucket backup and restore

The app stores uploads (knowledge files, attachments) in the bucket named by `S3_BUCKET`, reached through `S3_ENDPOINT` with `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` (`S3_REGION` optional). The repo has no S3 backup tooling (the compose `s3-init` service only creates the local bucket and sets CORS); use the provider's features.

**On Google Cloud (staging):** the files bucket (`terraform output -raw bucket`) has object versioning on, and noncurrent versions are deleted 30 days after they stop being current (`infra/gcp/main.tf`). Drill on the staging bucket:

```bash
BUCKET=$(terraform -chdir=infra/gcp output -raw bucket)
KEY="<object key of a test knowledge file uploaded on staging>"
gcloud storage objects describe "gs://$BUCKET/$KEY" --format='value(md5_hash)'   # note it
gcloud storage ls --all-versions "gs://$BUCKET/$KEY"                              # the live generation is listed
# delete it from the app (delete the knowledge source) or: gcloud storage rm "gs://$BUCKET/$KEY"
gcloud storage ls --all-versions "gs://$BUCKET/$KEY"                              # copy the noncurrent gs://...#<generation>
time gcloud storage cp "gs://$BUCKET/$KEY#<generation>" "gs://$BUCKET/$KEY"
gcloud storage objects describe "gs://$BUCKET/$KEY" --format='value(md5_hash)'   # must equal the first value
```

On any other provider:

1. Pick a backup method the provider supports. AWS S3 has bucket **versioning** (and replication). Cloudflare R2 does **not** support S3 bucket versioning, so on R2 schedule a copy of the bucket to a second bucket with an S3 sync tool. For any other S3-compatible store, check its documentation before relying on versioning.
2. Drill only on a **dedicated staging bucket**, never the production bucket. Upload a test knowledge file on staging and note its object key and checksum.
3. **Before deleting anything**, confirm that exact object is recoverable: its version is listed (versioning), or it is in the backup bucket with the same checksum (scheduled copy). If you cannot confirm it, stop and do not delete.
4. Delete the object in the staging bucket, restore it (previous version, or copy back from the backup bucket), and confirm the restored object's checksum matches and the knowledge source opens in the dashboard.
5. Record the restore time, the method and the tool used.

Coordinate the two recovery points. Rows point at object keys: a database newer than the bucket backup can reference objects that are missing, and a bucket newer than the database holds orphan objects (harmless). An object deleted after the database's recovery point is also missing from a newer bucket snapshot, so restore every object as it existed at the database's recovery point (with versioning, those versions; with a scheduled copy, a copy taken at or after that point, which still lacks objects deleted in between), Before reopening traffic, check **every** referenced object, not a sample: run `restore:check` (see [Postgres](#postgres-backup-and-restore-drill)) against the restored database and bucket; it lists every `data_source.storage_path` (non-null) and `message_attachment.storage_path` key missing from the bucket and fails if there is one (keys of `pending` sources, abandoned uploads, are warnings only). When a scheduled copy cannot cover the database's recovery point, restore the database to a point covered by the bucket copy instead, so both match.

### Error tracking

What is wired today (checked in code):

- **PostHog** is the only active monitoring provider (`packages/monitoring/web/src/providers/index.ts` and `server.ts` export PostHog). It captures unhandled browser errors and rejections, Next.js server request errors (`apps/web/instrumentation.ts` → `onRequestError`) and API exceptions that the error handler maps to a 5xx (`packages/api/src/utils/on-error.ts`); a route that returns a 5xx response itself is not captured. Reports hold the error type and stack, never the message ([what is sent](../PRIVACY_AND_DATA_LIFECYCLE.md#21-product-analytics-and-error-reports)): read the message in the logs.
- It is **off when `NEXT_PUBLIC_POSTHOG_KEY` is unset or empty** (made optional in #249). The production guard does not check it, so a deployment without the key starts normally and reports nothing. That is why G8 is a manual gate.
- `NEXT_PUBLIC_POSTHOG_HOST` defaults to `https://us.i.posthog.com`; set it to the region the owner chooses (EU or self-hosted may matter for data residency, #135). It is a `NEXT_PUBLIC_` value, so it is baked in at **build** time as well as read at runtime: set both before `next build`.
- **Sentry** code exists in `packages/monitoring/web/src/providers/sentry/` but is not selected, and its variables are not in `turbo.json`. Using Sentry instead of PostHog is a code change (switch the provider exports and add `NEXT_PUBLIC_SENTRY_DSN` to `turbo.json`), not a setting.
- The **worker** sends every error-level log line (reconciliation, outbox sweeps, loop crash, unhandled rejection, ...) to the same PostHog project, tagged `service: worker` (`apps/worker/src/error-tracking.ts`, #702), when `NEXT_PUBLIC_POSTHOG_KEY` is set in its runtime env (Terraform copies the `NEXT_PUBLIC_POSTHOG_*` entries of `web_env` into the worker). Only the `safeErrorSummary` name and a sanitized log message are sent; pending events are flushed during the drain (`WORKER_DRAIN_MS`). Its log alerts (G10) stay as they are.

Pass evidence for G8 (links or screenshots from PostHog error tracking):

1. **Browser:** from the console on a staging page, `setTimeout(() => { throw new RangeError("go-live G8 test") })`, after accepting analytics cookies. It shows up as `RangeError` with the message removed.
2. **Server:** an API exception on staging. There is no test-error route; the simplest trigger is during the restore drill (G5) or a planned maintenance window on staging: make the database unreachable for a moment and call a database-backed route such as `GET /api/widget/<agentId>/config`, which then fails with a 500 through the API error handler.
3. **Worker:** a worker error on staging, for example a Moyasar reconciliation pass with a revoked test key in staging, or a database outage as in step 2 (the worker logs `Baynun worker loop crashed` or a pass failure). The exception shows up in PostHog with `service: worker` and no message bodies, tokens or customer data.
4. **Alert:** a PostHog alert on new errors or error spikes, routed to a human.

### Uptime alerts

- **Repo covers:** uptime checks and alerts on `/api/health` and `/api/ready` (not yet `/api/worker-health`) in [`infra/gcp/monitoring.tf`](../../infra/gcp/monitoring.tf) (channels from `alert_emails` / `alert_sms`; test notification in [`infra/gcp/README.md`](../../infra/gcp/README.md#alerts)), plus load balancer 5xx and Cloud SQL CPU, disk and connection alerts.
- Monitor `GET https://<domain>/api/health` (expects HTTP 200 and `{"status":"ok"}`) from an external uptime service, every 1 min, alert after 2 consecutive failures, to at least one phone and one email.
- Do **not** monitor `/api/status`: since #254 it needs a signed-in global admin outside local development, so an unauthenticated probe would always fail.
- Also monitor `GET https://<domain>/api/ready` (expects HTTP 200 and `{"status":"ok"}`) with the same cadence and alert rule. `/api/health` is liveness only: it answers before the rate limiter and does not touch the database, so it stays green during a database outage. `/api/ready` runs `SELECT 1` and answers 503 `{"status":"unavailable"}` when the database fails or takes over 3 s (`packages/api/src/monitor.ts`). It sits behind the global per-IP limit (300/min), which a 1 min probe never reaches.
- Also monitor `GET https://<domain>/api/worker-health` (expects HTTP 200 and `{"status":"ok"}`) with the same cadence, as its **own** alert named "worker": the web app can be fine while this one is red (#1036). It answers 503 `{"status":"unavailable"}` when no worker beat in the last 5 min, when none ever did, or when the database fails (then `/api/ready` is red too). What a beat proves: [Worker](#worker). Turn the alert on once a worker runs in that environment; a new worker turns it green about 1 min after its start.
- Test alert for `/api/worker-health`: on staging, stop the worker, wait about 7 min for the alert, start it again.
- Test alert for `/api/ready`: during the G5 restore drill or a planned staging window, make the database unreachable for 3 min and confirm the alert arrives. On Google Cloud staging: `gcloud sql instances patch baynun-staging-db --activation-policy NEVER` (stops the instance), wait for the alert, then `--activation-policy ALWAYS`. Never on production.
- On Google Cloud, Cloud Monitoring uptime checks can do this; they are in [`infra/gcp/monitoring.tf`](../../infra/gcp/monitoring.tf) (#701). A check from Google's own probes does not cover a Google Cloud outage: the status page (G23) should use an uptime service outside Google Cloud.
- Optional end-to-end check: a synthetic `GET /api/widget/<agentId>/config` for a published test agent every 5 min (that route reads the agent row). It must send an `Origin` (or `Referer`) header from the agent's allowed domains, or it gets a 403.
- Also alert on the host's own signals: container restarts, disk above 80 %, database connections near the limit. On Google Cloud: Cloud SQL CPU, disk and connections, and the load balancer's 5xx ratio (#701).

### Worker

**Repo covers:** on GCP, worker error-line and missing-heartbeat alerts in [`infra/gcp/monitoring.tf`](../../infra/gcp/monitoring.tf) (heartbeat alert behind `worker_heartbeat_alert`, see [`infra/gcp/README.md`](../../infra/gcp/README.md#alerts)).

The worker (`apps/worker`, image `apps/worker/Dockerfile`) runs ingestion, the WhatsApp outbox, the email outbox (staff replies a request could not finish), appointment notice emails, "a customer is waiting" emails and Moyasar reconciliation in one process. It has no HTTP port:

- **Health:** it touches `baynun-worker.alive` in the OS temp directory every 15 s; the Dockerfile `HEALTHCHECK` fails when the file is older than 60 s. This proves the process is alive, not that jobs succeed. Alert when the container is unhealthy or restarts; to test the alert, freeze the worker on staging with `docker kill --signal=SIGSTOP <worker-container>` (the probes keep running, the heartbeat goes stale and three failed probes mark it unhealthy after about 2 to 3 min), confirm the alert arrives, then `docker kill --signal=SIGCONT <worker-container>`. Test the stopped-container or restart alert separately.
- **Stored heartbeat (any host, #1036):** every minute the worker writes the time to the one-row table `worker_heartbeat`, which `GET /api/worker-health` reads ([monitor setup](#uptime-alerts)). It stops when the worker is down, cannot reach the database, or has a **stuck loop**. The `Worker heartbeat` log line stops when the worker is down or stuck, but **keeps going while only the database is unreachable**. A loop is stuck with one pass still running after 15 min, or 45 min for loops whose passes may rightly be long (ingestion, missions, mail, mailbox, billing, Telegram, Meta and retention; `MAX_PASS_MS` in `apps/worker/src/heartbeat.ts`). A loop waiting for its next pass is never stuck. So a stopped worker shows after 5 min, a stuck loop after 20 or 50 min; the log line `Worker loop stuck; heartbeat withheld` names the loop. It does not prove that jobs succeed: a pass that fails quickly still beats. With several workers, one healthy worker keeps it green, since it runs every loop. A worker that keeps crashing but lives over a minute each time can also stay green, so keep the host's restart alert on. If the billing code cannot load, it stays green too: alert on `Billing reconciliation unavailable`. Fix a stuck worker by restarting it: its jobs are claimed again when their lease ends.
- **On Google Cloud (Cloud Run worker pool):** the Dockerfile `HEALTHCHECK` is **not used** (Cloud Run ignores it, and the pool has no port to probe), so the heartbeat file proves nothing there. Liveness comes from logs instead: the worker logs `Worker heartbeat` (`INFO`) every 5 min while its loops run and stops when one is stuck or shutdown starts (#700, #1036). Terraform sets `LOG_FORMAT=json` on the worker and web, so each log line is one JSON object with `severity`, `message` and its fields (unset: plain text, as locally). Alert when no heartbeat arrives for 15 min (#701; log-based metric on `resource.type="cloud_run_worker_pool" AND jsonPayload.message="Worker heartbeat"`), and on errors with `severity>=ERROR AND jsonPayload.message="Baynun worker loop crashed"` (same for the messages below). Check it by hand: `gcloud run worker-pools describe baynun-staging-worker --region me-central2` and `gcloud logging read 'resource.type="cloud_run_worker_pool" AND jsonPayload.message="Worker heartbeat"' --limit 5`. To test the stopped-worker alert on staging: `gcloud run worker-pools update baynun-staging-worker --region me-central2 --instance-count 0` (flag name: **owner to confirm** against the installed `gcloud`), wait for the alert, then set it back to `1`.
- **Shutdown:** give it a stop grace period of 45 s (it drains for up to 30 s after SIGTERM). Cloud Run gives about 10 s, so `infra/gcp` sets `WORKER_DRAIN_MS=8000`.
- **Logs** (shared console logger: plain text locally, JSON with `LOG_FORMAT=json`; errors on stderr): `Starting Baynun background ingestion worker` at start (`apps/worker/src/cli.ts`); from `apps/worker/src/index.ts`, `WhatsApp outbox swept` when the sweep did work and `Billing reconciliation pass` when reconciliation claimed rows. Alert on `Billing reconciliation failed`, `Billing reconciliation unavailable`, `WhatsApp outbox sweep failed`, `Baynun worker loop crashed`, `Worker loop stuck; heartbeat withheld` and `Unhandled promise rejection in worker`.
- **Prove the jobs, not just the logs:** on staging, upload a knowledge file and confirm it reaches indexed; send a staff reply on a WhatsApp test conversation (simulator is off in production, so this needs the #140 number or a staging WABA test number) and confirm it leaves the outbox; with Moyasar, create a test payment and confirm reconciliation settles it.
- **Billing:** reconciliation runs while Moyasar is the selected provider and `MOYASAR_SECRET_KEY` is set on the worker; with Moyasar selected, the production guard also refuses to start the worker without `MOYASAR_SECRET_KEY` and `MOYASAR_WEBHOOK_SECRET`. Set the same billing, ZATCA and database variables on the worker as on the web app.

### Load test

**Proposed target (an assumption to confirm, not a measured need).** No launch-scale figure exists in the repo. Assumed first-launch scale: 50 active workspaces, 2 concurrent visitor conversations each at peak (100 conversations), one visitor turn per 30 s (~3.5 chat turns/s), and about 10 lightweight requests (widget config, message history, dashboard reads) per turn. That gives ~35 RPS; with ~1.5x headroom the proposal is **50 RPS sustained for 10 min, of which 5 RPS are chat turns**. Latency targets come from `docs/QUALITY_GATES.md` (time to first token p95 < 800 ms, total turn p95 < 3.5 s); non-chat p95 < 500 ms and 5xx < 0.1 % are proposed here.

Before running:

- **Rate limits will dominate a naive test.** Every API route except `/api/health` shares a global limit of 300 requests/min per client IP (`GLOBAL_IP_LIMIT_PER_MINUTE`). The widget chat adds, per workspace, 120/min per IP and 20/min per session by default (`packages/api/src/modules/abuse/service.ts`), plus a per-workspace limit that defaults from the plan. A new conversation's session key is the client IP, so fresh chats from one IP share one 20/min bucket whatever `visitorId` they send. `IP_RATE_LIMIT_MULTIPLIER` has no effect off localhost (and the production guard rejects any value other than `1`).
- **So:** generate load from enough correctly attributed source IPs (at 45 RPS through the global limit that is at least 9 IPs; plan for 15+), for example a distributed load-test service or several runners, with `TRUSTED_PROXY_PROVIDER` set so the app sees the real client IPs. Raise the per-IP, per-session and per-workspace limits for the one staging test workspace through `PATCH /api/organizations/<workspaceId>/abuse-controls` (body fields `ipRequestsPerMinute`, `sessionRequestsPerMinute`, `workspaceRequestsPerMinute`; audited), and reset them afterwards.
- **Model mode:** run the full 10 min with `AI_CHAT_PROVIDER=offline` and `AI_EMBEDDING_PROVIDER=offline` to measure the platform itself without model cost, then a short run with the real provider to measure first streamed text. Never load-test a production workspace, or a live model key without a spend cap.
- **Test agent:** a published staging agent whose pre-chat form has no required fields (or pass the answers with `--prechat '<json>'`), with the load generator's origin in its allowed domains: every widget request sends that `Origin` header. Give it an indexed knowledge source that answers the `--message` questions: a question with no matching chunk is refused before the model is called (`X-Refusal`), which measures nothing, so the script fails the gate when over half the turns are refusals.
- **Message quota:** every turn counts against the test workspace's monthly message allowance (100 on the free plan, `packages/billing/shared/src/config/entitlements.ts`, plus any message credits). A 10 min run at 5 turns/s is 3,000 turns, and each re-run adds more. Past the allowance a turn still answers 200, with a static notice and `X-Quota-Exceeded`, and never reaches the model; the same goes for out-of-hours (`X-Out-Of-Hours`) and hand-off (`X-Escalated`) replies. The script counts those as "without model" and fails the gate, so put the workspace on a plan or give it credits that cover every run, keep its business hours open for the run, give it no Chatwoot hand-off, and let no staff take over the test conversations.
- **pgvector 0.8.0 or later** on the staging database: retrieval sets `hnsw.iterative_scan` (`packages/api/src/modules/knowledge/vector-store.ts`), which older pgvector rejects, so every knowledge-backed turn fails with a 500 (#463). Check with `SELECT extversion FROM pg_extension WHERE extname = 'vector';`.

Each virtual user is one visitor conversation:

1. First turn: `POST /api/widget/<agentId>/chat/stream` with body `{"messages":[{"role":"user","content":"..."}],"visitorId":"<unique per virtual user>"}`. Keep the `X-Conversation-Id` and `X-Visitor-Token` response headers.
2. Later turns: the same route with `"conversationId":"<id>"` in the body and the `X-Visitor-Token` header.
3. Between turns: `GET /api/widget/<agentId>/config` and `GET /api/widget/<agentId>/conversations/<conversationId>/messages` (with `X-Visitor-Token`).

Target mix per second: 5 chat turns, 30 config reads, 10 message-history reads, 5 `GET /api/health`.

**Tool:** `pnpm load-test` (`tooling/scripts/src/load-test.mjs`; Node's own `fetch`, no load-test package is a repo dependency). It runs the flow above at that mix on an open-loop schedule (a slow server cannot slow the generator down and hide its own latency), times the first streamed text chunk of each chat turn, and prints the G11 verdict. Exit code 0 = gate passed, 1 = failed, 2 = bad flags. Run it on each runner with that runner's share of the rate, then merge the reports:

```bash
# On each runner (its own source IP); --rps is this runner's share of the 50.
pnpm load-test --base-url https://<staging-host> --confirm-host <staging-host> \
  --agent-id <agentId> --origin https://<allowed-domain> \
  --rps 5 --duration 600 --model offline --out runner-1.json

# Then, in one place: sums targets and counts, recomputes percentiles from all samples.
pnpm load-test merge runner-*.json --out g11-offline.json
```

- `--confirm-host` must repeat the host of any non-local `--base-url`, so a typo cannot point the load at another host. Never point it at production.
- Each virtual user is a visitor conversation of `--turns` turns (default 5), with `--turn-gap` seconds (default 30) between the end of one turn and the next. Keep the gap: a conversation's later turns share one 20/min session bucket. `--message` (repeatable) sets the questions; the defaults are generic English and Arabic support questions, so pass ones the test agent's knowledge answers.
- The real-model run: `--model real --duration 60` (or longer) at the same mix. Only that run gates chat first text p95 < 800 ms and complete turn p95 < 3.5 s, computed over answered turns only (refused turns and broken streams are counted but never timed); the offline run gates everything else and needs the full 600 s.
- Start every runner together with the same `--duration`: `merge` fails unless all of them were running for at least 90 % of the run (within 60 s of each other for 600 s, 6 s for 60 s) against the same `--base-url`, `--agent-id` and `--origin`, with each runner's report listed once. The merged report keeps each runner's window (`runs`) and all samples.
- The verdict fails on: any route below 98 % of its target in **2xx** RPS, 429 share ≥ 1 %, errors (5xx, other 4xx, timeouts, broken streams) ≥ 0.1 %, non-chat p95 ≥ 500 ms, any chat turn answered without the model (quota, out of hours, hand-off), refusals on over half the turns, requests the generator dropped at `--max-in-flight` (add runners), a run shorter than the minimum, or merged reports that were not one concurrent run against one target. A run that reaches its RPS through 429s fails.

G11 evidence: the merged report (`g11-offline.json` and the real-model one; per route the 2xx RPS, p50/p95/p99, status counts with 429 and errors apart, and chat first text), plus database CPU and connection count during the run from the host's metrics, which the script cannot see.

#### From GitHub Actions

The `Load test / staging (G11)` workflow ([`.github/workflows/load-test-staging.yml`](../../.github/workflows/load-test-staging.yml)) runs the recipe above from `runners` GitHub-hosted jobs at once, each at `total_rps / runners`, then merges their reports and writes the verdict to the run summary.

1. **Variables (Owner, once):** repository variables `STAGING_URL` and `PRODUCTION_URL`, both https origins with no path. The workflow refuses to run when either is unset or malformed, or when their hosts match (case and trailing dots ignored). It compares host names only, so keep `STAGING_URL` pointed at staging, never at a production alias.
2. **No spend (Owner, before every run):** the workflow calls no provider itself, but each chat turn runs staging's chat path. Before an `offline` run set `AI_CHAT_PROVIDER=offline` and `AI_EMBEDDING_PROVIDER=offline` on the staging web service and redeploy. The workflow's probe job reads widget config first (no model call) and stops the run unless staging answers `X-Ai-Offline: true`, a header widget config and chat send only while chat and embeddings are both offline (a `real` run stops if it is there). During an `offline` run each runner stops and fails the gate on any chat turn without it. Give the test workspace no WhatsApp number, no Chatwoot hand-off, no tools or integrations (Shopify, Salla) and no outgoing webhooks, so a turn reaches nothing outside staging. A `real` run calls staging's live model: use a key with a provider-side spend cap, keep it short (`duration` 60 to 120), and tick `confirm_spend_cap` (the workflow refuses `real` without it). Afterwards restore the provider settings.
3. **Test workspace:** the steps in [Before running](#load-test) (published agent, the workflow's `origin` in its allowed domains, limits raised through `abuse-controls`, message allowance, open hours, pgvector 0.8.0+).
4. **Run:** Actions → `Load test / staging (G11)` → Run workflow, with `agent_id`, `origin`, `total_rps` (50), `duration` (600 offline, 60 or more real), `runners` (15), `model`. Or from a shell:

   ```bash
   gh workflow run load-test-staging.yml -f agent_id=<agentId> -f origin=https://<allowed-domain> \
     -f total_rps=50 -f duration=600 -f runners=15 -f model=offline
   ```

5. **Read:** the `Merge and verdict` job passes only when the gate passes, every runner reported and the merged target equals `total_rps`. Its summary shows the merged verdict and the 429 share per route; the `load-test-g11-<run id>` artifact holds `g11-offline.json` (or `g11-real.json`), the G11 evidence. A run below 50 RPS or shorter than the minimum (600 s offline, 60 s real) is a smoke run: its verdict line reads "Smoke run, not G11 evidence" and its artifact is `load-test-smoke-<run id>` with `smoke-<model>.json`, never G11 evidence. Each runner's own report is kept as `load-test-runner-<n>` for 30 days.

- **Source IPs:** each GitHub-hosted job usually gets its own public IP, but GitHub does not guarantee it. If two runners share an IP, that IP carries twice the per-IP rate and collects 429s: with the test workspace's limits raised, a per-route 429 share well above 0 % in the merged report means IPs collided. Re-run with more runners, or use self-hosted runners or a load-test service with known IPs.
- **Start together:** runners wait for a common start two minutes after the probe job. Keep `runners` below the account's concurrent job limit (GitHub Free: 20 Linux jobs); queued jobs start late and `merge` refuses runs that overlap less than 90 %.
- **Inputs:** `agent_id` (letters, digits, `_`, `-`), `origin` (http(s) origin), `total_rps` (above 0, at most 500), `duration` (10 to 3600 s), `runners` (1 to 40); anything else is refused before a runner starts. A warning shows when one runner's share is over the 300/min per-IP limit.

**Local dry run (2026-12-08, not G11 evidence):** one runner, 50 RPS for 600 s, against `pnpm --filter web start` with the local compose database (pgvector 1.0) and the offline model; the seeded agent with one indexed knowledge source; `IP_RATE_LIMIT_MULTIPLIER=20` (local only) and the test workspace's widget limits and message credits raised. Verdict PASS: every request 2xx (chat 3,000 over 610 conversations, config 18,000, message reads 5,998, health 3,000), 0 dropped, 0 refusals, 0 turns without the model; p95 chat turn 144 ms (first text 128 ms), config 32 ms, message reads 41 ms, health 18 ms. One host is not staging: it shows the tool and the flow work, not the capacity. On a database with pgvector 0.6.0, 597 of 600 turns failed with a 500 (#463).

### Security findings process

The register is [`docs/audit/07-security-register.md`](../audit/07-security-register.md) (pre-staging: the audit and the PR review verdicts, triaged; the staging scan's findings are added when it runs). The `security` label exists; severity labels do not yet, and no workflow enforces the review steps below. This section is the process to follow, and the severity labels are a **proposal**.

1. **Findings sources:** the Codex review run on each PR by the build process (its final verdict is posted as a PR comment), `docs/archive/audit/06-codex-review.md` (the pre-launch audit), the [ZAP baseline scan of **staging**](#staging-security-scan-zap) (or a vendor pentest, G27) before launch, and `pnpm audit:deps` (fails on high/critical advisories not allowlisted in `tooling/scripts/audit-allowlist.json`; the weekly `CI / Advisories (weekly report)` workflow lists current advisories without failing).
2. **Register:** every finding from those sources is listed once in the G12 evidence (a table: source, finding, severity, issue link, status), so nothing depends on a label being applied correctly.
3. **Triage:** each P0 or P1 finding becomes a GitHub issue with `type:bug` and `release-blocker`. P0 = exploitable now (auth bypass, cross-tenant data, payment tampering, secret exposure); P1 = exploitable with preconditions, or a broken security control. Label it `security` too (the label exists). Proposal: create `severity:P0` and `severity:P1` labels and apply them.
4. **Gate check on launch day:** every register row marked P0/P1 is closed with a linked fix (and, for scan findings, a re-scan showing it is gone), and once the labels exist this returns an empty list (an error from the command is a failed check, not a pass):

```bash
gh issue list -R xb3sox/baynun --state open --label security --label severity:P0
gh issue list -R xb3sox/baynun --state open --label security --label severity:P1
```

### Staging security scan (ZAP)

`Security / ZAP staging scan` (`.github/workflows/security-scan-staging.yml`) runs the OWASP ZAP baseline scan (passive: it spiders and reads responses, no attack payloads) with ZAP 2.17.0, pinned by image digest. It runs on demand only and scans nothing but the `STAGING_URL` repository variable.

- **Targets:** `/`, `/ar`, `/en`, `/pricing`, `/auth/login`, `/api/health`, and one hosted chat page: the `chat_path` input, else the `STAGING_CHAT_PATH` repository variable (for example `/ar/chat/<workspace>/<agent>` of a staging test agent). Without either, the run warns and skips the chat page.
- **Guards:** the job fails before scanning when `STAGING_URL` or `PRODUCTION_URL` (both repository variables, both required) is unset or not an `https://` origin without userinfo or path, when either holds a newline, or when their hosts match (case and trailing dots ignored). It compares host names only: an alias of production under another name (its `*.run.app` URL, a CNAME) is not caught, so keep `STAGING_URL` on staging.
- **Rules:** [`tooling/zap/rules.tsv`](../../tooling/zap/rules.tsv) lists each ignored rule and why. Only informational or low-risk noise may be ignored, in a reviewed PR. An ignored rule never hides a High.
- **Result:** the job fails on any High alert or when a scan does not complete. The run summary counts alerts by risk; the `zap-staging-<run id>` artifact holds the HTML, JSON and Markdown report per path (`NN-<path>`, numbered so names never collide) for 90 days.

Run it (owner or agent with `actions: write`):

```bash
gh workflow run security-scan-staging.yml -R xb3sox/baynun -f chat_path=/ar/chat/<workspace>/<agent>
gh run list -R xb3sox/baynun --workflow security-scan-staging.yml --limit 1   # note the run id
gh run watch <run-id> -R xb3sox/baynun --exit-status
gh run download <run-id> -R xb3sox/baynun -D zap-reports
```

Add the findings to [the register](../audit/07-security-register.md):

1. Add a section "Staging scan (ZAP)" with the run link, the commit it scanned, and the date; update the summary's "Not run yet" line.
2. One row per alert (rule ID and name, not per URL): rule, finding, severity, issue, status. Map ZAP risk to the register's scale by impact: a High is at least P1; a Medium is P1 when it breaks a security control (for example a missing CSP or HSTS on a page), else P2; Low and Informational are P2 or "accepted" with the reason.
3. Each P0 or P1 gets an issue (`type:bug`, `release-blocker`, `security`), per [Security findings process](#security-findings-process). Close it only with a fix and a re-run of the scan showing the alert gone; link that run.
4. An alert accepted as a false positive goes into `tooling/zap/rules.tsv` as `IGNORE` (Low or Informational rules only) with its reason, in the same PR as the register row.

G27 evidence for the scan path: the run link, the artifact, and the register commit with 0 open High.

### Accessibility pass

- The E2E suite in `apps/web/e2e` (Arabic RTL smoke test, launch journey) runs in CI on every PR; use the CI run of the release commit as evidence. Running it locally (`pnpm with-env pnpm --filter web test:e2e`) needs Playwright browsers and the local services, and it migrates and seeds the configured database, so never point it at a shared or production database.
- Check by hand, in ar and en, at 375 px and desktop: landing, sign-in, sign-up, dashboard home, inbox, agent setup, knowledge, billing, the widget and the hosted chat page. Keyboard only, screen reader (NVDA or VoiceOver) on sign-in, widget chat and inbox reply, and an automated audit (Lighthouse accessibility in Chrome DevTools, no repo dependency).
- File each problem as an issue with the `accessibility` label (it exists in the repo), title starting `[P0]` or `[P1]` when it blocks launch: P0 = a core task (sign up, sign in, chat in the widget, reply in the inbox) cannot be done by keyboard or screen-reader users; P1 = it can, with a serious barrier, or primary actions fail WCAG AA contrast. Record the pages, locales, browsers and tools covered in the G13 evidence.

### Moyasar webhook

> After launch (#72): use this when billing switches back to Moyasar. At launch the provider is Stripe (#839).

1. **Provider:** the build selects Stripe today. First select Moyasar: change `selected.ts`, `index.ts` and `env.ts` in `packages/billing/web/src/providers/`. The webhook route is `/api/billing/webhook/<provider>` (`packages/api/src/modules/billing/router.ts`), so `/api/billing/webhook/moyasar`; `STRIPE_*` settings are not read.
2. **Keys:** production build and start (web) and start (worker) require `MOYASAR_SECRET_KEY` (`sk_test_...` or `sk_live_...`) and `MOYASAR_WEBHOOK_SECRET` (16+ chars); `MOYASAR_PUBLISHABLE_KEY` is optional (`pk_test_...`/`pk_live_...`). Set them in the web build environment, the web runtime and the worker (rules: `docs/OPERATIONS.md` section 4). A live key (`sk_live_...`) is refused until the ZATCA seller profile is complete in those same places (G16).
3. **Register the webhook:** set `MOYASAR_LOG_WEBHOOK_VERIFICATION_CODE=true` on the web app **only for the setup window**; in the Moyasar dashboard register `https://<domain>/api/billing/webhook/moyasar` with the `MOYASAR_WEBHOOK_SECRET` value as the secret token and the `payment_paid`, `payment_failed`, `payment_refunded` and `payment_voided` events; read the dashboard's verification code from the log line `[moyasar] webhook verification code: ...`, finish verification, then remove the variable and redeploy.
4. **Sandbox run (G15):** do steps 2 and 3 on staging with Moyasar **test** keys first. Then, on production with live keys (#72), repeat them for the webhook verification only (G22).
5. On staging (G15): make one test payment for a test workspace and confirm it settles via the webhook (`GET /api/billing/entitlements?referenceId=<workspaceId>`, signed in as that workspace's owner, shows the plan and billing status); make a second while the webhook is not delivered (for example not yet registered) and confirm the worker's reconciliation settles it. Prove which path settled each one from the billing audit rows, recording the payment id and source for both: `SELECT created_at, action, actor_type, diff->>'paymentId' AS payment_id, diff->>'source' AS source FROM audit_event WHERE workspace_id = '<workspaceId>' AND action LIKE 'billing.%' ORDER BY created_at;` (`source` is `webhook` or `reconcile`). Refund one test payment and void another from the Moyasar dashboard (#141) and confirm billing status follows. With invoicing on, each gets a credit note against its tax invoice (#144): `SELECT credit_note_number, invoice_number, reason, total FROM tax_credit_note WHERE reference_id = '<workspaceId>' ORDER BY sequence_number;`.

### Status page and on-call

- **Status page:** use a hosted status page fed by the same external monitor as G9, so there is no extra infrastructure. Hosting it apart from the app's host keeps it up during an outage. Add components for Web app, Widget and hosted chat, WhatsApp, and Billing.
- **Incident updates:** post within 15 min of a confirmed customer-facing outage, then every 30 min until resolved, in Arabic and English.
- **On-call:** one named person and one backup for launch week. G8, G9 and G10 alerts go to both by phone. Escalate to the backup after 15 min without an acknowledgement.
- **Incidents:** severity, roles, first-hour commands, customer messages and the personal-data breach process are in the [incident response runbook](incident-response.md) (G26).
- **Support:** the Baynun-run support inbox (#353) is watched in KSA business hours. First reply within 4 h. Outages are linked to the status page instead of being answered one by one. Macros, refund rules and escalation: [support playbook](support-playbook.md).

### Rollback plan

Staging runs on Google Cloud ([`deploy.md`](deploy.md#google-cloud-staging-me-central2)); production deploys only through `CD / Deploy production` ([`deploy-production.yml`](../../.github/workflows/deploy-production.yml), [`deploy.md`](deploy.md#production-on-gcp)), whose automatic rollback is the same step as staging's. The plan to rehearse on staging (G21):

1. **Keep the previous release deployable:** tag every image with the commit SHA; keep at least the last 3 (Artifact Registry keeps the last 10, `infra/gcp/main.tf`). Cloud Run keeps old web revisions, so the web rollback is a traffic switch.
2. **Code rollback:** redeploy the previous web and worker images together. On Google Cloud: `gcloud run services update-traffic baynun-<env>-web --region me-central2 --to-revisions <previous-revision>=100` and `gcloud run worker-pools deploy baynun-<env>-worker --region me-central2 --image <previous-worker-image>` (the same commands the deploy workflow's `⏪ Roll back` step runs on a failed deploy; it prints both values as `Previous web revision` and `Previous worker image`). When the release's migrations were checked as compatible with the previous image (see [Migrations](#migrations)), the database is **not** rolled back.
3. **Bad or incompatible migration, or data corruption:** put the web app in maintenance (stop traffic at the proxy) and stop the worker so nothing writes; restore into a new database (G5 recipe, here on the production database server, with the application role present so owners and grants are recreated) and, if needed, the objects into a **new, separate bucket** at a matching point (see [S3](#s3-bucket-backup-and-restore)), never in place over the live bucket; verify access **as the application role** (the two `APP_URL` checks in G5) and run `restore:check` against the restored database and the recovered bucket (every referenced object must be present, abandoned `pending` uploads excepted; if it fails, traffic stays closed); switch `DATABASE_URL` and the `S3_*` settings together while writes are still stopped; keep the original database and bucket untouched as the fallback pair until the incident is closed; start the previous images; reopen traffic. Accept the data loss window (RPO) and say so in the incident note. Never run a destructive migration as a rollback.
4. **Feature-level off switch:** leaving the ZATCA seller profile incomplete stops invoice generation (`docs/OPERATIONS.md` section 3). Do not unset `MOYASAR_SECRET_KEY` on the worker to stop reconciliation: the production guard then refuses to start the worker.
5. Record the rollback time in the G21 evidence.

## Known gaps (follow-ups, not blocking this runbook)

- Sentry is not wired; PostHog is the only error tracker (owner to confirm, see the scope note).
- Staging deploy is automated but not applied (#134 owner steps); production has its tfvars example and deploy workflow (`deploy-production.yml`) but is not applied.
- `db:status` exits 0 even with pending migrations, so it cannot gate a deploy script by itself (the Cloud Run migrate job works around it with `grep`).
- On a Postgres with pgvector older than 0.8.0 every knowledge-backed chat turn fails (#463). `db:status` and the worker start stop on it, but the web start does not check, so run `db:status` on every deploy. The compose image (`pgvector/pgvector:pg18`) is recent enough; a host-installed Postgres may not be.
