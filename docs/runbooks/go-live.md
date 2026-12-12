# Go-live runbook (public launch gate)

**Issue:** #142 · **Epic:** #25 Launch · **Last reviewed:** 2026-12-08

Public launch happens only when every row in the gate table is **pass** with an evidence link. Nothing has been deployed yet and there is no staging environment: hosting, region and domain are an owner decision (#135), and the deploy pipeline is #134: the web and worker images and the deploy steps are in [`deploy.md`](deploy.md), not yet run on a host. The drills below are written down but **have not been executed**.

For launch purposes this runbook supersedes the Qdrant parts of `docs/BACKUP_AND_RESTORE.md` and `docs/DEPLOYMENT.md`: vectors live in Postgres with pgvector, so there is no Qdrant snapshot to back up. Chatwoot remains an optional integration.

**Scope note on #142:** the issue asks for "Sentry". The code ships PostHog as the selected error tracker and Sentry is not wired (see [Error tracking](#error-tracking)). G8 gates on PostHog; the owner either accepts that substitution or asks for Sentry to be wired as a separate change.

## Status legend

| Status                 | Meaning                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------- |
| **blocked-on-owner**   | Needs an owner decision, account, key, legal text or a real phone number first.       |
| **blocked-on-staging** | The repo side exists; it can only be proven on a deployed staging or production host. |
| **ready**              | Can be run and evidenced today, without staging or owner input.                       |
| **pass**               | Done, with the evidence link filled in. Only the item owner sets this.                |

"Owner" in the table is the role responsible for the evidence: **Owner** = the product owner (human); **Eng** = whoever operates the deployment.

## Gate table

| #   | Item                                  | Owner | Pass criterion                                                                                                                                                                                                                                                         | Status             | Evidence |
| --- | ------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | -------- |
| G1  | Hosting, region, domain chosen        | Owner | #135 closed: host + region in `DECISIONS.md` (created by #135), DNS access, secrets in the host's secret manager; its Postgres offers **pgvector 0.8.0 or later** (#463)                                                                                               | blocked-on-owner   |          |
| G2  | Staging + deploy pipeline             | Eng   | #134 closed (web Dockerfile, deploy runbook, health checks after deploy) and staging reachable over https on the host from G1                                                                                                                                          | blocked-on-owner   |          |
| G3  | Production-config guard passes        | Eng   | Web build, web start and worker start succeed with `NODE_ENV=production` and the real secrets (guard: `packages/api/src/production-config.ts`); no `Invalid production configuration` line; the worker start's **pgvector 0.8.0** minimum check passes (#463)          | blocked-on-staging |          |
| G4  | Migrations applied                    | Eng   | `db:status` against the target database prints `(none)` under `Pending migrations:` ([recipe](#migrations)); the script exits 0 either way, so read the output                                                                                                         | blocked-on-staging |          |
| G5  | Postgres backup + timed restore drill | Eng   | Backup cadence evidenced (schedule or PITR setting) meets the RPO; a timed restore into an empty pgvector database finishes inside the RTO and the [restore checks](#postgres-backup-and-restore-drill) pass                                                           | blocked-on-staging |          |
| G6  | S3 bucket backup + restore drill      | Eng   | Bucket versioning (or a scheduled copy) is on; one deleted test object is restored byte-identical and its knowledge source opens again ([recipe](#s3-bucket-backup-and-restore))                                                                                       | blocked-on-staging |          |
| G7  | `SECRETS_ENCRYPTION_KEY` escrowed     | Owner | The key is stored outside the host (second secret store or offline), and the restore drill (G5) used that copy. Without it, restored WhatsApp tokens and tool secrets cannot be decrypted and the audit chain's keyed hashes cannot be verified                        | blocked-on-owner   |          |
| G8  | Error tracking on (PostHog)           | Eng   | `NEXT_PUBLIC_POSTHOG_KEY` set at build and runtime; a browser test error and a server-side test error from staging both show up in PostHog error tracking; an alert rule routes to a human ([recipe](#error-tracking))                                                 | blocked-on-owner   |          |
| G9  | Uptime alerts on health and ready     | Eng   | External monitor polls `GET /api/health` and `GET /api/ready` every 1 min, alerts a human after 2 failures; a test alert was received for each ([recipe](#uptime-alerts))                                                                                              | blocked-on-staging |          |
| G10 | Worker running and alerting           | Eng   | Worker container healthy (Docker `HEALTHCHECK`); seeded work completes (a knowledge file indexes, a staged WhatsApp send leaves the outbox, with Moyasar a pending payment is reconciled); a forced unhealthy state raises an alert ([recipe](#worker))                | blocked-on-staging |          |
| G11 | Load test at target                   | Eng   | Proposed target met as **successful** (2xx) RPS per route: 50 RPS mixed for 10 min, 429 < 1 %, 5xx < 0.1 %, non-chat p95 < 500 ms; on the real model, chat first streamed text p95 < 800 ms and complete turn p95 < 3.5 s ([recipe](#load-test))                       | blocked-on-staging |          |
| G12 | Security pass                         | Eng   | [Findings register](../audit/07-security-register.md) shows 0 open P0/P1 ([process](#security-findings-process)), including a staging scan; `pnpm audit:deps` green on the release commit                                                                              | blocked-on-staging |          |
| G13 | Accessibility pass                    | Eng   | The manual checklist in [Accessibility pass](#accessibility-pass) done in ar and en; no open `accessibility` issue titled `[P0]` or `[P1]`                                                                                                                             | ready              |          |
| G14 | Moyasar live keys and pricing         | Owner | Moyasar live keys supplied (#72) and stored as `MOYASAR_SECRET_KEY` / `MOYASAR_WEBHOOK_SECRET` on web (build and runtime) and worker; pricing approved (#70). Moyasar is already the selected provider (#261)                                                          | blocked-on-owner   |          |
| G15 | Moyasar sandbox run (test keys)       | Eng   | On staging with `sk_test_` keys: webhook verified, one test payment settles via the webhook, one via worker reconciliation, one refund and one void reflected in billing status ([recipe](#moyasar-webhook))                                                           | blocked-on-staging |          |
| G22 | Moyasar production webhook verified   | Eng   | With live keys: webhook at `https://<domain>/api/billing/webhook/moyasar` verified in the Moyasar dashboard with the four events subscribed; `MOYASAR_LOG_WEBHOOK_VERIFICATION_CODE` removed afterwards ([recipe](#moyasar-webhook))                                   | blocked-on-owner   |          |
| G23 | Public status page                    | Owner | A status page on its own domain (e.g. `status.<domain>`) shows the G9 monitors; linked from the footer and help center (#353); one test incident posted and resolved ([recipe](#status-page-and-on-call))                                                              | blocked-on-owner   |          |
| G24 | On-call and support contact           | Owner | Named on-call person and backup for launch week (2027-01-26 → 2027-02-08) receive G8/G9/G10 alerts on phone; support inbox answers within 4 h in KSA business hours ([recipe](#status-page-and-on-call))                                                               | blocked-on-owner   |          |
| G16 | ZATCA seller profile configured       | Owner | Seller details supplied (#73, #130); all required `ZATCA_SELLER_*` set on web and worker; `/admin` shows invoicing on; one invoice reviewed by an accountant (`docs/OPERATIONS.md` section 3)                                                                          | blocked-on-owner   |          |
| G17 | Legal pages counsel-approved          | Owner | #118 closed: signed AR + EN privacy, terms, refund, cookie, DPA texts published                                                                                                                                                                                        | blocked-on-owner   |          |
| G18 | Production LLM and embeddings         | Owner | #136 closed: `AI_CHAT_PROVIDER` / `AI_EMBEDDING_PROVIDER` chosen and keys supplied (or `offline` chosen on purpose)                                                                                                                                                    | blocked-on-owner   |          |
| G19 | WhatsApp production acceptance        | Owner | #140 closed: real-number loop recorded (inbound, AI reply, takeover, staff reply, resume AI, delivery receipts), a template sent outside the 24 h window, customer connect and revoke flow documented and tested, Meta app review and business verification (#68) done | blocked-on-owner   |          |
| G20 | Launch journey green                  | Eng   | The launch journey E2E (#133, `apps/web/e2e`) is green on the release commit in CI, and one manual run of the same journey passes on staging                                                                                                                           | blocked-on-staging |          |
| G21 | Rollback plan rehearsed               | Eng   | One rollback to the previous image done on staging and timed ([plan](#rollback-plan))                                                                                                                                                                                  | blocked-on-owner   |          |

G2 and G21 wait on a host (#135); the images and the deploy runbook ([`deploy.md`](deploy.md), #134) exist but have not been run on one. G14 and G22 wait on Moyasar live keys (#72); G15 needs staging and a Moyasar test account.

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

Targets from `docs/BACKUP_AND_RESTORE.md`: RPO < 1 h, RTO < 30 min. A nightly logical dump alone gives an RPO of up to 24 h: meeting 1 h needs the host's point-in-time recovery (WAL archiving) or managed backups, which depends on the host (#135). G5 evidence therefore has two parts: the configured backup schedule or PITR setting (screenshot or config), and a timed restore to a recent point using that mechanism. The `pg_dump` drill below is the host-independent fallback and proves the restore path, not the RPO.

Backup (custom format, from any machine with the Postgres 18 client tools). Run the count queries from the checks below on the source right after the dump finishes and keep them with the dump; on a busy database they are close to, not identical with, the dump's snapshot, so compare with a small tolerance on fast-moving tables:

```bash
# source URL without a password; the password comes from a protected ~/.pgpass (chmod 600) or PGPASSFILE
SOURCE_URL="postgresql://<backup-role>@<production-db-host>:5432/<database>"
DUMP_FILE="wasil_$(date +%Y%m%d_%H%M%S).dump"
pg_dump --format=custom --file="$DUMP_FILE" "$SOURCE_URL"
```

Timed restore into a **new, uniquely named** database on a **separate, isolated restore server** running the same image as production (`pgvector/pgvector:pg18`, see `docker-compose.yml`). Never use the production server for the drill. First create the application role(s) on the restore server with the same names as in production, so the restore keeps the original owners and grants. `vector` is not a trusted extension, so a superuser creates the database and the extension and runs the restore (the dump's own `CREATE EXTENSION IF NOT EXISTS` then does nothing):

```bash
set -euo pipefail   # stop at the first failure, e.g. when the database name already exists
# psql, createdb and pg_restore read passwords from ~/.pgpass / PGPASSFILE, never from the URL or the command line
ADMIN_URL="postgresql://<superuser>@<isolated-restore-host>:5432"   # never the production server
RESTORE_DB="wasil_restore_$(date +%Y%m%d_%H%M%S)"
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
- every non-null `data_source.storage_path` and `message_attachment.storage_path` is in the bucket (paged `ListObjectsV2` per top-level folder, not one request per row); it prints the count checked and every missing key;
- row counts for `organization`, `tax_invoice` and `audit_event` (compare with the counts kept with the dump).

It never prints the connection string or keys. On GCP, Cloud SQL has no public IP, so run it as a one-off Cloud Run job in the VPC from the migrate image (the worker Dockerfile's `migrate` target, which holds `packages/db` and its dependencies), with the **restore copy's** `DATABASE_URL` and the drill bucket's credentials in their own Secret Manager secrets (never the production ones, never on the command line):

```bash
gcloud run jobs deploy wasil-staging-restore-check \
  --region="$REGION" --image="$MIGRATE_IMAGE" \
  --service-account="<a runtime account that can read only the secrets below>" \
  --network=wasil-staging --subnet=wasil-staging-run --vpc-egress=private-ranges-only \
  --max-retries=0 --task-timeout=900s \
  --command=node --args=--import,tsx,src/scripts/restore-check.ts \
  --set-env-vars=S3_BUCKET="$DRILL_BUCKET",S3_ENDPOINT=https://storage.googleapis.com,S3_REGION=auto \
  --set-secrets=DATABASE_URL=restore-check-database-url:latest,S3_ACCESS_KEY_ID=restore-check-s3-key-id:latest,S3_SECRET_ACCESS_KEY=restore-check-s3-secret:latest
gcloud run jobs execute wasil-staging-restore-check --region="$REGION" --wait   # fails when the check fails
```

Locally or from any host that reaches the database, the same image runs it with `docker run --rm -e DATABASE_URL -e S3_BUCKET -e S3_ENDPOINT -e S3_REGION -e S3_ACCESS_KEY_ID -e S3_SECRET_ACCESS_KEY <migrate-image> node --import tsx src/scripts/restore-check.ts`.

Then start a staging web instance against the restored database, with the app role's full `DATABASE_URL` (password included) injected from the secret store, since the app does not read `~/.pgpass`. With the escrowed key, the restored database's stored tool secrets and WhatsApp tokens become usable, and the tool executor can send them to external URLs, so first: make the instance reachable only by the drill operators (no public DNS; VPN or an IP allowlist), and block its outbound network traffic except to the restore database and the drill bucket. It must also be **isolated from production integrations**: no live Moyasar, WhatsApp or email keys, the worker stopped, and **no production S3 credentials**. Before starting it, copy the objects into a separate drill bucket and point `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` at that bucket, with credentials that can reach only that bucket. Use the escrowed `SECRETS_ENCRYPTION_KEY` (G7). Sign in, open a conversation and a knowledge source, and, signed in as an owner of a workspace with audit events, call `GET /api/organizations/<workspaceId>/audit/verify`: a valid chain proves the key matches (the audit hashes are keyed from `SECRETS_ENCRYPTION_KEY`, as is the vault for WhatsApp tokens and tool secrets). Record: dump size, restore wall-clock time, total time to a working app.

### S3 bucket backup and restore

The app stores uploads (knowledge files, attachments) in the bucket named by `S3_BUCKET`, reached through `S3_ENDPOINT` with `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` (`S3_REGION` optional). The repo has no S3 backup tooling (the compose `s3-init` service only creates the local bucket and sets CORS); use the provider's features:

1. Pick a backup method the provider supports. AWS S3 has bucket **versioning** (and replication). Cloudflare R2 does **not** support S3 bucket versioning, so on R2 schedule a copy of the bucket to a second bucket with an S3 sync tool. For any other S3-compatible store, check its documentation before relying on versioning.
2. Drill only on a **dedicated staging bucket**, never the production bucket. Upload a test knowledge file on staging and note its object key and checksum.
3. **Before deleting anything**, confirm that exact object is recoverable: its version is listed (versioning), or it is in the backup bucket with the same checksum (scheduled copy). If you cannot confirm it, stop and do not delete.
4. Delete the object in the staging bucket, restore it (previous version, or copy back from the backup bucket), and confirm the restored object's checksum matches and the knowledge source opens in the dashboard.
5. Record the restore time, the method and the tool used.

Coordinate the two recovery points. Rows point at object keys: a database newer than the bucket backup can reference objects that are missing, and a bucket newer than the database holds orphan objects (harmless). An object deleted after the database's recovery point is also missing from a newer bucket snapshot, so restore every object as it existed at the database's recovery point (with versioning, those versions; with a scheduled copy, a copy taken at or after that point, which still lacks objects deleted in between), Before reopening traffic, check **every** referenced object, not a sample: run `restore:check` (see [Postgres](#postgres-backup-and-restore-drill)) against the restored database and bucket; it lists every `data_source.storage_path` (non-null) and `message_attachment.storage_path` key missing from the bucket and fails if there is one. When a scheduled copy cannot cover the database's recovery point, restore the database to a point covered by the bucket copy instead, so both match.

### Error tracking

What is wired today (checked in code):

- **PostHog** is the only active monitoring provider (`packages/monitoring/web/src/providers/index.ts` and `server.ts` export PostHog). It captures unhandled browser errors and rejections, Next.js server request errors (`apps/web/instrumentation.ts` → `onRequestError`) and API exceptions that the error handler maps to a 5xx (`packages/api/src/utils/on-error.ts`); a route that returns a 5xx response itself is not captured.
- It is **off when `NEXT_PUBLIC_POSTHOG_KEY` is unset or empty** (made optional in #249). The production guard does not check it, so a deployment without the key starts normally and reports nothing. That is why G8 is a manual gate.
- `NEXT_PUBLIC_POSTHOG_HOST` defaults to `https://us.i.posthog.com`; set it to the region the owner chooses (EU or self-hosted may matter for data residency, #135). It is a `NEXT_PUBLIC_` value, so it is baked in at **build** time as well as read at runtime: set both before `next build`.
- **Sentry** code exists in `packages/monitoring/web/src/providers/sentry/` but is not selected, and its variables are not in `turbo.json`. Using Sentry instead of PostHog is a code change (switch the provider exports and add `NEXT_PUBLIC_SENTRY_DSN` to `turbo.json`), not a setting.
- The **worker** does not send errors to PostHog: it writes them with the shared console logger (`console.error`, so stderr). Worker failures are covered by G10 (container health + log alerts), not by G8.

Pass evidence for G8 (links or screenshots from PostHog error tracking):

1. **Browser:** from the console on a staging page, `setTimeout(() => { throw new Error("go-live G8 test") })`.
2. **Server:** an API exception on staging. There is no test-error route; the simplest trigger is during the restore drill (G5) or a planned maintenance window on staging: make the database unreachable for a moment and call a database-backed route such as `GET /api/widget/<agentId>/config`, which then fails with a 500 through the API error handler.
3. **Alert:** a PostHog alert on new errors or error spikes, routed to a human.

### Uptime alerts

- Monitor `GET https://<domain>/api/health` (expects HTTP 200 and `{"status":"ok"}`) from an external uptime service, every 1 min, alert after 2 consecutive failures, to at least one phone and one email.
- Do **not** monitor `/api/status`: since #254 it needs a signed-in global admin outside local development, so an unauthenticated probe would always fail.
- Also monitor `GET https://<domain>/api/ready` (expects HTTP 200 and `{"status":"ok"}`) with the same cadence and alert rule. `/api/health` is liveness only: it answers before the rate limiter and does not touch the database, so it stays green during a database outage. `/api/ready` runs `SELECT 1` and answers 503 `{"status":"unavailable"}` when the database fails or takes over 3 s (`packages/api/src/monitor.ts`). It sits behind the global per-IP limit (300/min), which a 1 min probe never reaches.
- Test alert for `/api/ready`: during the G5 restore drill or a planned staging window, make the database unreachable for 3 min and confirm the alert arrives.
- Optional end-to-end check: a synthetic `GET /api/widget/<agentId>/config` for a published test agent every 5 min (that route reads the agent row). It must send an `Origin` (or `Referer`) header from the agent's allowed domains, or it gets a 403.
- Also alert on the host's own signals: container restarts, disk above 80 %, database connections near the limit.

### Worker

The worker (`apps/worker`, image `apps/worker/Dockerfile`) runs ingestion, the WhatsApp outbox, appointment notice emails and Moyasar reconciliation in one process. It has no HTTP port:

- **Health:** it touches `wasil-worker.alive` in the OS temp directory every 15 s; the Dockerfile `HEALTHCHECK` fails when the file is older than 60 s. This proves the process is alive, not that jobs succeed. Alert when the container is unhealthy or restarts; to test the alert, freeze the worker on staging with `docker kill --signal=SIGSTOP <worker-container>` (the probes keep running, the heartbeat goes stale and three failed probes mark it unhealthy after about 2 to 3 min), confirm the alert arrives, then `docker kill --signal=SIGCONT <worker-container>`. Test the stopped-container or restart alert separately.
- **Shutdown:** give it a stop grace period of 45 s (it drains for up to 30 s after SIGTERM).
- **Logs** (plain text from the shared console logger; errors on stderr): `Starting Wasil background ingestion worker` at start (`apps/worker/src/cli.ts`); from `apps/worker/src/index.ts`, `WhatsApp outbox swept` when the sweep did work and `Billing reconciliation pass` when reconciliation claimed rows. Alert on `Billing reconciliation failed`, `Billing reconciliation unavailable`, `WhatsApp outbox sweep failed`, `Wasil worker loop crashed` and `Unhandled promise rejection in worker`.
- **Prove the jobs, not just the logs:** on staging, upload a knowledge file and confirm it reaches indexed; send a staff reply on a WhatsApp test conversation (simulator is off in production, so this needs the #140 number or a staging WABA test number) and confirm it leaves the outbox; with Moyasar, create a test payment and confirm reconciliation settles it.
- **Billing:** reconciliation runs while Moyasar is the selected provider and `MOYASAR_SECRET_KEY` is set on the worker; in production the guard already refuses to start the worker without `MOYASAR_SECRET_KEY` and `MOYASAR_WEBHOOK_SECRET`. Set the same billing, ZATCA and database variables on the worker as on the web app.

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

**Local dry run (2026-12-08, not G11 evidence):** one runner, 50 RPS for 600 s, against `pnpm --filter web start` with the local compose database (pgvector 1.0) and the offline model; the seeded agent with one indexed knowledge source; `IP_RATE_LIMIT_MULTIPLIER=20` (local only) and the test workspace's widget limits and message credits raised. Verdict PASS: every request 2xx (chat 3,000 over 610 conversations, config 18,000, message reads 5,998, health 3,000), 0 dropped, 0 refusals, 0 turns without the model; p95 chat turn 144 ms (first text 128 ms), config 32 ms, message reads 41 ms, health 18 ms. One host is not staging: it shows the tool and the flow work, not the capacity. On a database with pgvector 0.6.0, 597 of 600 turns failed with a 500 (#463).

### Security findings process

The register is [`docs/audit/07-security-register.md`](../audit/07-security-register.md) (pre-staging: the audit and the PR review verdicts, triaged; the staging scan's findings are added when it runs). The `security` label exists; severity labels do not yet, and no workflow enforces the review steps below. This section is the process to follow, and the severity labels are a **proposal**.

1. **Findings sources:** the Codex review run on each PR by the build process (its final verdict is posted as a PR comment), `docs/audit/06-codex-review.md` (the pre-launch audit), a Strix (or equivalent) scan of **staging** before launch, and `pnpm audit:deps` (fails on high/critical advisories not allowlisted in `tooling/scripts/audit-allowlist.json`; the weekly `CI / Advisories (weekly report)` workflow lists current advisories without failing).
2. **Register:** every finding from those sources is listed once in the G12 evidence (a table: source, finding, severity, issue link, status), so nothing depends on a label being applied correctly.
3. **Triage:** each P0 or P1 finding becomes a GitHub issue with `type:bug` and `release-blocker`. P0 = exploitable now (auth bypass, cross-tenant data, payment tampering, secret exposure); P1 = exploitable with preconditions, or a broken security control. Label it `security` too (the label exists). Proposal: create `severity:P0` and `severity:P1` labels and apply them.
4. **Gate check on launch day:** every register row marked P0/P1 is closed with a linked fix (and, for scan findings, a re-scan showing it is gone), and once the labels exist this returns an empty list (an error from the command is a failed check, not a pass):

```bash
gh issue list -R xb3sox/wasil --state open --label security --label severity:P0
gh issue list -R xb3sox/wasil --state open --label security --label severity:P1
```

### Accessibility pass

- The E2E suite in `apps/web/e2e` (Arabic RTL smoke test, launch journey) runs in CI on every PR; use the CI run of the release commit as evidence. Running it locally (`pnpm with-env pnpm --filter web test:e2e`) needs Playwright browsers and the local services, and it migrates and seeds the configured database, so never point it at a shared or production database.
- Check by hand, in ar and en, at 375 px and desktop: landing, sign-in, sign-up, dashboard home, inbox, agent setup, knowledge, billing, the widget and the hosted chat page. Keyboard only, screen reader (NVDA or VoiceOver) on sign-in, widget chat and inbox reply, and an automated audit (Lighthouse accessibility in Chrome DevTools, no repo dependency).
- File each problem as an issue with the `accessibility` label (it exists in the repo), title starting `[P0]` or `[P1]` when it blocks launch: P0 = a core task (sign up, sign in, chat in the widget, reply in the inbox) cannot be done by keyboard or screen-reader users; P1 = it can, with a serious barrier, or primary actions fail WCAG AA contrast. Record the pages, locales, browsers and tools covered in the G13 evidence.

### Moyasar webhook

1. **Provider:** Moyasar is the selected billing provider (`packages/billing/web/src/providers/selected.ts`, #261). The webhook route is `/api/billing/webhook/<provider>` (`packages/api/src/modules/billing/router.ts`), so `/api/billing/webhook/moyasar`; `STRIPE_*` settings are not read.
2. **Keys:** production build and start (web) and start (worker) require `MOYASAR_SECRET_KEY` (`sk_test_...` or `sk_live_...`) and `MOYASAR_WEBHOOK_SECRET` (16+ chars); `MOYASAR_PUBLISHABLE_KEY` is optional (`pk_test_...`/`pk_live_...`). Set them in the web build environment, the web runtime and the worker (rules: `docs/OPERATIONS.md` section 4). A live key (`sk_live_...`) is refused until the ZATCA seller profile is complete in those same places (G16).
3. **Register the webhook:** set `MOYASAR_LOG_WEBHOOK_VERIFICATION_CODE=true` on the web app **only for the setup window**; in the Moyasar dashboard register `https://<domain>/api/billing/webhook/moyasar` with the `MOYASAR_WEBHOOK_SECRET` value as the secret token and the `payment_paid`, `payment_failed`, `payment_refunded` and `payment_voided` events; read the dashboard's verification code from the log line `[moyasar] webhook verification code: ...`, finish verification, then remove the variable and redeploy.
4. **Sandbox run (G15):** do steps 2 and 3 on staging with Moyasar **test** keys first. Then, on production with live keys (#72), repeat them for the webhook verification only (G22).
5. On staging (G15): make one test payment for a test workspace and confirm it settles via the webhook (`GET /api/billing/entitlements?referenceId=<workspaceId>`, signed in as that workspace's owner, shows the plan and billing status); make a second while the webhook is not delivered (for example not yet registered) and confirm the worker's reconciliation settles it. Prove which path settled each one from the billing audit rows, recording the payment id and source for both: `SELECT created_at, action, actor_type, diff->>'paymentId' AS payment_id, diff->>'source' AS source FROM audit_event WHERE workspace_id = '<workspaceId>' AND action LIKE 'billing.%' ORDER BY created_at;` (`source` is `webhook` or `reconcile`). Refund one test payment and void another from the Moyasar dashboard (#141) and confirm billing status follows. With invoicing on, each gets a credit note against its tax invoice (#144): `SELECT credit_note_number, invoice_number, reason, total FROM tax_credit_note WHERE reference_id = '<workspaceId>' ORDER BY sequence_number;`.

### Status page and on-call

- **Status page:** use a hosted status page fed by the same external monitor as G9, so there is no extra infrastructure. Hosting it apart from the app's host keeps it up during an outage. Add components for Web app, Widget and hosted chat, WhatsApp, and Billing.
- **Incident updates:** post within 15 min of a confirmed customer-facing outage, then every 30 min until resolved, in Arabic and English.
- **On-call:** one named person and one backup for launch week. G8, G9 and G10 alerts go to both by phone. Escalate to the backup after 15 min without an acknowledgement.
- **Support:** the Wasil-run support inbox (#353) is watched in KSA business hours. First reply within 4 h. Outages are linked to the status page instead of being answered one by one. Macros, refund rules and escalation: [support playbook](support-playbook.md).

### Rollback plan

Blocked until the host (#135) exists. The images and deploy steps are in [`deploy.md`](deploy.md) (#134); `CI / Publish / Web` still targets Vercel and is not the deploy path under ADR-011. The plan to rehearse once the host exists:

1. **Keep the previous release deployable:** tag every image with the commit SHA; keep at least the last 3.
2. **Code rollback:** redeploy the previous web and worker images together. When the release's migrations were checked as compatible with the previous image (see [Migrations](#migrations)), the database is **not** rolled back.
3. **Bad or incompatible migration, or data corruption:** put the web app in maintenance (stop traffic at the proxy) and stop the worker so nothing writes; restore into a new database (G5 recipe, here on the production database server, with the application role present so owners and grants are recreated) and, if needed, the objects into a **new, separate bucket** at a matching point (see [S3](#s3-bucket-backup-and-restore)), never in place over the live bucket; verify access **as the application role** (the two `APP_URL` checks in G5) and run `restore:check` against the restored database and the recovered bucket (every `data_source.storage_path` and `message_attachment.storage_path` key must be present; if it fails, traffic stays closed); switch `DATABASE_URL` and the `S3_*` settings together while writes are still stopped; keep the original database and bucket untouched as the fallback pair until the incident is closed; start the previous images; reopen traffic. Accept the data loss window (RPO) and say so in the incident note. Never run a destructive migration as a rollback.
4. **Feature-level off switch:** leaving the ZATCA seller profile incomplete stops invoice generation (`docs/OPERATIONS.md` section 3). Do not unset `MOYASAR_SECRET_KEY` on the worker to stop reconciliation: the production guard then refuses to start the worker.
5. Record the rollback time in the G21 evidence.

## Known gaps (follow-ups, not blocking this runbook)

- Worker errors are logged only; they do not reach PostHog.
- Sentry is not wired; PostHog is the only error tracker.
- No image registry and no automated deploy to a host yet: the images build in CI only (`CI / Docker images`), and [`deploy.md`](deploy.md) is a manual procedure (#134, #135).
- `docs/BACKUP_AND_RESTORE.md` and `docs/DEPLOYMENT.md` still describe Qdrant.
- `db:status` exits 0 even with pending migrations, so it cannot gate a deploy script by itself.
- No severity labels yet; the `security` label exists (proposal in [Security findings process](#security-findings-process)).
- On a Postgres with pgvector older than 0.8.0 every knowledge-backed chat turn fails (#463). `db:status` and the worker start stop on it, but the web start does not check, so run `db:status` on every deploy. The compose image (`pgvector/pgvector:pg18`) is recent enough; a host-installed Postgres may not be.
