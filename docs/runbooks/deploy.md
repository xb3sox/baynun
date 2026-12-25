# Deploy runbook (web + worker)

Purpose: build, migrate, start, check and roll back a release. Last reviewed: 2026-12-22.

> **Hosting for now is Supabase + Vercel** (owner, 2026-12-20): use [supabase-vercel.md](supabase-vercel.md). The Google Cloud setup on this page is the earlier plan and has not been applied.

ADR-011 runs Baynun as two containers: a web container (Next.js + Hono API) and a worker container, with Postgres and **pgvector 0.8.0 or later** and S3-compatible storage. Earlier plan: the owner chose **Google Cloud me-central2 (Dammam)** for staging and production (#134, #135): the infrastructure is in [`infra/gcp/`](../../infra/gcp/README.md), staging deploys on every push to `main` (see [Google Cloud staging (me-central2)](#google-cloud-staging-me-central2)) and **production deploys only through `CD / Deploy production`** (`.github/workflows/deploy-production.yml`, manual, owner approval; see [Production](#production-on-gcp)). The old `CI / Publish / Web` Vercel workflow is removed. That setup **has not been applied to a real project yet**. The rest of this page is the host-agnostic procedure (a single Docker host), which the GCP pipeline follows step by step. What has been run: both images build in CI (`CI / Docker images`, `.github/workflows/docker-images.yml`), and the same images were started locally against the local Postgres and S3 (see [Local dry run](#local-dry-run)).

The launch gate (backups, alerts, load test, rollback drill) is [`go-live.md`](go-live.md); this page is only how to build, migrate, start and check a release.

## Images

| Image  | Dockerfile               | Build needs                                                | Runs                                                                                      |
| ------ | ------------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| web    | `apps/web/Dockerfile`    | the full web configuration (build args + BuildKit secrets) | `node apps/web/server.js` (Next.js standalone), port 3000                                 |
| worker | `apps/worker/Dockerfile` | nothing                                                    | `node dist/cli.js` (bundled JS, prod deps only); its `migrate` target runs the migrations |

Both: `node:24.23.0-alpine3.24` pinned by digest, pnpm from `package.json#packageManager` (corepack), frozen lockfile, install scripts off, run as the `node` user with root-owned app files, `HEALTHCHECK` built in. Build release images from a **fresh clone** of the release commit (never a working tree with local files: `.dockerignore` drops env files, keys and `node_modules`, but anything else untracked would enter the build context). Build both from the **repo root**. Tag the worker (and its `migrate` target, `baynun-worker-migrate:<sha>`) with the commit SHA and the web image with environment and SHA (`baynun-web:staging-<sha>`), because the web image differs per environment; keep at least the last 3 of each for [rollback](#rollback), and once a registry exists, deploy by digest.

### Why the web build needs configuration

`next build` runs in production mode and loads `apps/web/env.config.ts`, which runs the production-config guard (`packages/api/src/production-config.ts`, rules in `docs/OPERATIONS.md` section 4) with the web scope. The build stops with one error listing every missing or unsafe setting. On top of that, `NEXT_PUBLIC_*` values are inlined into the browser bundle at build time, so **build one web image per environment** (staging and production images differ even at the same SHA).

How secrets reach the build without ending up in the image:

- **Secrets** are [BuildKit secrets](https://docs.docker.com/build/building/secrets/) (`--secret id=NAME,env=NAME`). The Dockerfile mounts each one as an environment variable for the single `turbo build` step only. They are never `ARG` or `ENV`, so they are not in any layer, in `docker history` or in the image config. Next.js inlines only `NEXT_PUBLIC_*` into its output; server code reads the rest from the runtime environment. Two checks back this up: the build step itself fails when any build output contains one of the secret values (values of 16+ characters), and CI greps the saved image layers, history and config for each of its unique test secret values.
- **Non-secret settings** (public URLs, names, provider choices, S3 bucket and endpoint) are build args. They are visible in `docker history`, which is fine for them.
- **`ALLOW_LOCAL_PRODUCTION`** is a build arg for CI and local image tests only (it relaxes the https/localhost rules while `URL` is localhost). Never pass it for a real environment. It exists in the build stage only, not in the final image.

```bash
# On the build machine, with the environment's values loaded from the secret
# store into the shell (never typed on the command line or echoed).
# Secrets: passed by NAME; BuildKit reads each from the shell's environment.
SHA=$(git rev-parse --short HEAD)
ENV_NAME=staging   # the web image is per environment: tag it so
docker build -f apps/web/Dockerfile -t baynun-web:$ENV_NAME-$SHA \
  --build-arg URL --build-arg BETTER_AUTH_URL --build-arg NEXT_PUBLIC_URL \
  --build-arg NEXT_PUBLIC_PRODUCT_NAME --build-arg CONTACT_EMAIL \
  --build-arg EMAIL_FROM --build-arg TRUSTED_PROXY_PROVIDER \
  --build-arg S3_BUCKET --build-arg S3_ENDPOINT --build-arg S3_REGION \
  --build-arg NODEMAILER_HOST --build-arg NODEMAILER_PORT \
  --build-arg AI_CHAT_PROVIDER --build-arg AI_EMBEDDING_PROVIDER \
  --build-arg AI_CHAT_MODEL --build-arg AI_MODEL_PRICES \
  --build-arg NEXT_PUBLIC_POSTHOG_KEY --build-arg NEXT_PUBLIC_POSTHOG_HOST \
  --build-arg ZATCA_SELLER_NAME_AR --build-arg ZATCA_SELLER_NAME_EN \
  --build-arg ZATCA_SELLER_VAT_NUMBER --build-arg ZATCA_SELLER_CR_NUMBER \
  --build-arg ZATCA_SELLER_ADDRESS_LINE_1 --build-arg ZATCA_SELLER_ADDRESS_LINE_2 \
  --build-arg ZATCA_SELLER_CITY --build-arg ZATCA_SELLER_POSTAL_CODE \
  --build-arg ZATCA_INVOICE_PREFIX \
  --secret id=DATABASE_URL,env=DATABASE_URL \
  --secret id=BETTER_AUTH_SECRET,env=BETTER_AUTH_SECRET \
  --secret id=SECRETS_ENCRYPTION_KEY,env=SECRETS_ENCRYPTION_KEY \
  --secret id=S3_ACCESS_KEY_ID,env=S3_ACCESS_KEY_ID \
  --secret id=S3_SECRET_ACCESS_KEY,env=S3_SECRET_ACCESS_KEY \
  --secret id=NODEMAILER_USER,env=NODEMAILER_USER \
  --secret id=NODEMAILER_PASSWORD,env=NODEMAILER_PASSWORD \
  --secret id=STRIPE_SECRET_KEY,env=STRIPE_SECRET_KEY \
  --secret id=STRIPE_WEBHOOK_SECRET,env=STRIPE_WEBHOOK_SECRET \
  --secret id=OPENAI_API_KEY,env=OPENAI_API_KEY \
  .
docker build -f apps/worker/Dockerfile -t baynun-worker:$SHA .
docker build -f apps/worker/Dockerfile --target migrate -t baynun-worker-migrate:$SHA .
```

A `--build-arg NAME` without `=value` takes the value from the shell; an unset one stays unset. `OPENAI_API_KEY` is the only optional secret (needed when a provider is `openai`). The build does not need the database, S3, the mail server or the payment and AI providers (the local test build used a database URL with credentials that do not exist); it only checks the values. It does download the Google Fonts used by `next/font/google`, so a build needs internet access and depends on that service (pinning or vendoring the fonts is a follow-up). BuildKit can reuse the build layer when only a secret changed, skipping the build-time check; the output does not depend on secret values, and the same guard runs again when the containers start.

## Environment

Generated from the presets the code reads (`packages/*/src/**/env.ts`, `apps/web/env.config.ts`), the production rules in `packages/api/src/production-config.ts` and the env lists in `turbo.json`. Formats and rules: `docs/OPERATIONS.md` section 4. Required means the production guard refuses to build or start without it. Columns: **B** web build, **W** web runtime, **K** worker runtime. Secrets: **S**.

| Variable                                                                                                                                                                        | B   | W   | K   | S    | Required      | Notes                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | --- | --- | ---- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                                                                                  | x   | x   | x   | S    | yes           | `postgres://` URL of the app role                                                                                                                                                           |
| `BETTER_AUTH_SECRET`                                                                                                                                                            | x   | x   | x   | S    | yes           | 32+ chars, per environment                                                                                                                                                                  |
| `SECRETS_ENCRYPTION_KEY`                                                                                                                                                        | x   | x   | x   | S    | yes           | 32+ chars (`openssl rand -hex 32`); losing it makes stored channel secrets unreadable                                                                                                       |
| `URL`                                                                                                                                                                           | x   | x   | x   |      | yes           | public https origin                                                                                                                                                                         |
| `BETTER_AUTH_URL`                                                                                                                                                               | x   | x   | x   |      | yes (runtime) | the public origin (same as `URL`); without it the containerized web app rejects sign-in with `invalidOrigin` (seen in the local dry run)                                                    |
| `TRUSTED_PROXY_PROVIDER`                                                                                                                                                        | x   | x   | x   |      | yes           | `none`, `cloudflare`, `vercel`, `forwarded` or `gcp-lb` (Google Cloud load balancer, only with Cloud Run ingress `internal-and-cloud-load-balancing`); match the proxy in front of the host |
| `NEXT_PUBLIC_URL`, `NEXT_PUBLIC_PRODUCT_NAME`                                                                                                                                   | x   | x   |     |      | yes           | inlined into the browser bundle                                                                                                                                                             |
| `CONTACT_EMAIL`                                                                                                                                                                 | x   | x   |     |      | yes           | web only                                                                                                                                                                                    |
| `S3_BUCKET`, `S3_ENDPOINT`                                                                                                                                                      | x   | x   | x   |      | yes           | endpoint is an http(s) URL; bucket versioning: see `go-live.md` S3 recipe                                                                                                                   |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`                                                                                                                                      | x   | x   | x   | S    | yes           |                                                                                                                                                                                             |
| `S3_REGION`                                                                                                                                                                     | x   | x   | x   |      | no            |                                                                                                                                                                                             |
| `S3_PUBLIC_READ`                                                                                                                                                                |     | x   | x   |      | no            | `false` for a private bucket (GCS): avatars go through `/api/avatars/*` (signed redirect)                                                                                                   |
| `EMAIL_FROM`, `NODEMAILER_HOST`, `NODEMAILER_PORT`                                                                                                                              | x   | x   | x   |      | yes           | verification and password reset mail                                                                                                                                                        |
| `NODEMAILER_USER`, `NODEMAILER_PASSWORD`                                                                                                                                        | x   | x   | x   | S    | yes           |                                                                                                                                                                                             |
| `AI_CHAT_PROVIDER`, `AI_EMBEDDING_PROVIDER`                                                                                                                                     | x   | x   | x   |      | yes\*         | `openai` or `offline`; \*or just `OPENAI_API_KEY`                                                                                                                                           |
| `OPENAI_API_KEY`                                                                                                                                                                | x   | x   | x   | S    | if openai     |                                                                                                                                                                                             |
| `AI_BASE_URL`, `AI_CHAT_MODEL`, `AI_UTILITY_MODEL`, `AI_MODEL_PRICES`                                                                                                           | x   | x   | x   |      | no            | checked by the guard at build and start; a live model without a built-in price needs `AI_MODEL_PRICES`; a model OpenAI has retired is refused                                               |
| `AI_EMBEDDING_MODEL`, `AI_EMBEDDING_DIMENSIONS`                                                                                                                                 |     | x   | x   |      | no            |                                                                                                                                                                                             |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                                                                                                                                    | x   | x   | x   | S    | yes           | Stripe is the selected provider (`packages/billing/web/src/providers/selected.ts`); test keys on staging                                                                                    |
| `MOYASAR_SECRET_KEY`, `MOYASAR_WEBHOOK_SECRET`                                                                                                                                  | x   | x   | x   | S    | no            | only if Moyasar is selected again; `sk_test_` on staging                                                                                                                                    |
| `MOYASAR_PUBLISHABLE_KEY`                                                                                                                                                       | x   | x   |     |      | no            | `pk_test_` / `pk_live_`                                                                                                                                                                     |
| `MOYASAR_LOG_WEBHOOK_VERIFICATION_CODE`                                                                                                                                         |     | x   |     |      | no            | only while verifying the webhook (G22), then remove                                                                                                                                         |
| `ZATCA_SELLER_*`, `ZATCA_INVOICE_PREFIX`                                                                                                                                        | x   | x   | x   |      | if live key   | with a live key (`sk_live_`) the guard needs the profile; else invoicing stays off until complete (`docs/OPERATIONS.md` section 3)                                                          |
| `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`                                                                                                                           | x   | x   | x   |      | no            | error tracking (G8); a new key needs a new web image; the worker gets it from `web_env` (#702)                                                                                              |
| `NEXT_PUBLIC_DEFAULT_LOCALE`, `NEXT_PUBLIC_THEME_MODE`, `NEXT_PUBLIC_THEME_COLOR`, `NEXT_PUBLIC_AUTH_*`, `NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID`, `NEXT_PUBLIC_C15T_BACKEND_URL` | x   | x   |     |      | no            | build-time defaults in `apps/web/env.config.ts`                                                                                                                                             |
| `PRODUCT_NAME`, `DEFAULT_LOCALE`                                                                                                                                                | x   | x   | x   |      | no            | defaults `Baynun`, `ar` (build args with the same defaults)                                                                                                                                 |
| `WORKER_DRAIN_MS`                                                                                                                                                               |     |     | x   |      | no            | drain after SIGTERM, ms (default 30000); below the stop grace period (Cloud Run: about 10 s)                                                                                                |
| `EMAIL_THEME`                                                                                                                                                                   |     | x   | x   |      | no            |                                                                                                                                                                                             |
| `CHATWOOT_*`, `OTEL_EXPORTER_OTLP_*`, `GOOGLE_*` / `GITHUB_*` / `APPLE_*` OAuth, `AUTH_ANONYMOUS`                                                                               |     | x   | x   | some | no            | optional integrations, validated only when set                                                                                                                                              |
| `AUTH_INVITE_ONLY`                                                                                                                                                              |     | x   |     |      | no            | web only; unset = invite-only sign-up in production, `false` opens it to everyone; see "Invite-only sign-up" in `docs/OPERATIONS.md`                                                        |
| `CSP_REPORT_ONLY`                                                                                                                                                               |     | x   |     |      | no            | web only                                                                                                                                                                                    |
| `SUPPORT_WIDGET_AGENT_ID`                                                                                                                                                       |     | x   |     |      | no            | web only; an agent of this deployment shown as the chat widget on /contact and /docs (unset: no widget)                                                                                     |
| `WHATSAPP_SIMULATOR_ENABLED`, `META_SIMULATOR_ENABLED`, `AUTH_RATE_LIMIT_MULTIPLIER`, `IP_RATE_LIMIT_MULTIPLIER`, `ALLOW_LOCAL_PRODUCTION`, `SKIP_ENV_VALIDATION`               |     |     |     |      | **unset**     | test knobs: leave unset (the guard rejects the first four)                                                                                                                                  |
| `NODE_ENV`                                                                                                                                                                      |     | x   | x   |      | set           | `production`, set by both images                                                                                                                                                            |
| `PORT`, `HOSTNAME`                                                                                                                                                              |     | x   |     |      | set           | `3000`, `0.0.0.0`, set by the web image                                                                                                                                                     |

Keep all of these in the host's secret store (one set per environment) and pass them to the containers as environment variables (`--env-file` from a file readable only by the deploy user, or the host's secret mechanism). Never bake them into an image or commit them.

## Deploy steps

Order: **build → migrate → web + worker → checks**. The previous release keeps running until the migration is done, unless the release says otherwise (next section).

### 1. Read the release's migrations

List the new files in `packages/db/migrations` since the running release. Most migrations are additive and the previous images keep working on the new schema. When a migration is not (a drop or rename, or one whose PR says to run it with the app stopped), stop the web and worker containers before step 2 and start the new ones right after it. Example: the tenant-isolation migrations planned in #247 (`0045`, `0046`, not merged yet) are marked "run with the app stopped".

**`0045_ingestion_job_types` (#40, worker-run inline text, resync and embedding migration):** stop the old worker before step 2 and start the new worker before (or together with) the new web. An old worker cannot read the new job types: it fails to claim a `migrate` job (no source), and that job, oldest in the queue, blocks every workspace's ingestion; it also fails `inline` jobs (their text is in the job payload). The migration marks duplicate active jobs of one source as failed: count them first (`SELECT source_id, count(*) FROM ingestion_job WHERE status IN ('queued','processing') GROUP BY source_id HAVING count(*) > 1;`). Its unique indexes are built without `CONCURRENTLY`, so job writes wait while they build. Rollback of the schema (previous images only): drop the two `ingestion_job_one_active_*` indexes and `embedding_migration_stage`; restore `source_id NOT NULL` only once no job has a null `source_id`.

### 2. Migrate (before starting the new images)

Run from the **new migrate image** (`--target migrate` of the worker Dockerfile; the worker image itself carries production dependencies only), with the target `DATABASE_URL` (drizzle-kit applies the migrations in `packages/db/migrations`, forward only):

```bash
docker run --rm --env-file /etc/baynun/staging.env \
  baynun-worker-migrate:$SHA node /app/node_modules/drizzle-kit/bin.cjs migrate
docker run --rm --env-file /etc/baynun/staging.env \
  baynun-worker-migrate:$SHA node --import tsx src/scripts/status.ts
# Under "Pending migrations:" expect "(none)". Pending migrations still exit 0, so read the output.
# Then "pgvector: <version> (minimum 0.8.0)"; it exits 1 when pgvector is missing or too old.
```

The env file path is an example; use the host's secret mechanism.

**pgvector version:** the database needs **pgvector 0.8.0 or later**. Retrieval sets `hnsw.iterative_scan`, which older versions reject, so every knowledge-backed chat turn would fail with a 500 (#463). The compose image (`pgvector/pgvector:pg18`) is recent enough; distribution packages (Ubuntu 24.04 ships 0.6.0) and some managed Postgres offers are not. `db:status` above and the worker start compare `extversion` from `pg_extension` with the minimum and stop with the fix in the message: upgrade pgvector on the server, then run `ALTER EXTENSION vector UPDATE;` in the app database. The web start does not check it. Do not start the new images until `db:status` exits 0.

**Database roles:** migration `0016` runs `CREATE EXTENSION IF NOT EXISTS vector`, and `vector` is not a trusted extension, so on a fresh managed database where the app role is not a superuser, an administrator creates it once first (`CREATE EXTENSION IF NOT EXISTS vector;` in the app database). The migrating role must own the schema objects it alters (in practice: the app role, which created them). CI and the local dry run migrate as a superuser, so they do not prove this on a real host. Do **not** use the `CI / Publish db` workflow here: it always migrates the `Production` environment's `DATABASE_URL`. It is for production only (`go-live.md` [Migrations](go-live.md#migrations)); staging migrates with the command above against the staging database.

### 3. Start web and worker

```bash
docker run -d --name baynun-web --restart unless-stopped \
  --env-file /etc/baynun/staging.env -p 127.0.0.1:3000:3000 baynun-web:$ENV_NAME-$SHA
docker run -d --name baynun-worker --restart unless-stopped --stop-timeout 45 \
  --env-file /etc/baynun/staging.env baynun-worker:$SHA
```

- The web container listens on port 3000 inside; put the TLS proxy (Caddy, Traefik, the platform's router) in front and set `TRUSTED_PROXY_PROVIDER` to match it.
- Per-agent widget country rules read the visitor country only from that proxy: `cloudflare` (`cf-ipcountry`, IP geolocation on) or `vercel` (`x-vercel-ip-country`). With `none` or `forwarded` the country is unknown, so rules are not applied (allowed and logged).
- The worker has no port. Give it a stop grace period above its 30 s drain (`--stop-timeout 45`, compose `stop_grace_period: 45s`).
- Run one worker per environment (job claims use `FOR UPDATE SKIP LOCKED`, so a second one is safe but not needed).
- **Replacing a running release** (single host, short gap): `docker stop --time 45 baynun-worker && docker rm baynun-worker`, `docker stop baynun-web && docker rm baynun-web`, then the two `docker run` commands above with the new SHA. Without a gap: start the new web as `baynun-web-<sha>` on another host port (`-p 127.0.0.1:3001:3000`), wait until it is `healthy`, then run a database-backed check against it before any traffic moves (`curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -H 'origin: <URL>' -d '{"email":"no-such-user@example.com","password":"not-a-real-password"}' http://127.0.0.1:3001/api/auth/sign-in/email` must print `401`, which means the database answered); switch the proxy upstream to it, and remove the old web container only after the public checks in step 4 pass; the worker is always stopped before the new one starts. Write down the live web container name and host port (and the previous SHA) in the deploy record: the checks below and a rollback use them (`baynun-web` and `3000` in the commands here are the stop-and-replace defaults).
- **Rolling back** is the same replacement with the previous SHA (see [Rollback](#rollback)).

### 4. Post-deploy checks

1. **Production-config guard:** a missing or unsafe setting shows up as `Invalid production configuration (N problems)` with the variable names (never values) in `docker logs`. The **worker** exits at start. The **web** server keeps running, but the guard runs on every request (from `env.config.ts` in the proxy), so every route, `/api/health` included, answers 500 and the container turns `unhealthy`. Fix the env and restart.
2. **Web health:** `docker inspect --format '{{.State.Health.Status}}' <live web container>` is `healthy`, and from outside `curl -fsS https://<domain>/api/health` returns `{"status":"ok"}`. This is liveness only (it does not touch the database), so also check that `curl -fsS https://<domain>/api/ready` returns `{"status":"ok"}` (database readiness), load `https://<domain>/ar` and sign in once with a test account. `tooling/github/smoke/smoke.sh https://<domain>` runs the three URL checks (the same script the deploy workflows run); it retries each path for about 2 minutes (`SMOKE_ATTEMPTS`, `SMOKE_INTERVAL`) and exits 1 when one fails.
3. **Worker:** `docker inspect --format '{{.State.Health.Status}}' baynun-worker` is `healthy` (heartbeat file, about 1 min after start), and `docker logs baynun-worker` shows `Starting Baynun background ingestion worker` (a pgvector older than 0.8.0 stops it before that line with `pgvector <version> is too old`) with none of the alert lines from `go-live.md` [Worker](go-live.md#worker).
4. **Migrations:** the step 2 status output shows no pending migrations (G4 evidence).

## Rollback

Follow `go-live.md` [Rollback plan](go-live.md#rollback-plan): redeploy the previous `baynun-web:<env>-<sha>` and `baynun-worker:<sha>` together, replacing the live containers recorded at deploy time as in step 3. The database is not rolled back when the release's migrations were checked as compatible with the previous images (step 1); otherwise it needs the restore path described there. Never run a destructive migration as a rollback.

## Google Cloud staging (me-central2)

Staging runs on Google Cloud in **me-central2 (Dammam)**. Terraform in [`infra/gcp/`](../../infra/gcp/README.md) creates the environment; [`.github/workflows/deploy-staging.yml`](../../.github/workflows/deploy-staging.yml) (`CD / Deploy staging`) deploys it on every push to `main` and on demand. Until the repository variables exist the workflow skips with a notice and stays green.

| Piece       | GCP resource                                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| web         | Cloud Run service `baynun-staging-web`, reachable only through a regional HTTPS load balancer (ingress internal + LB)         |
| worker      | Cloud Run worker pool `baynun-staging-worker`: CPU always allocated, 1 instance                                               |
| migrations  | Cloud Run job `baynun-staging-migrate` (the worker Dockerfile's `migrate` target)                                             |
| Postgres    | Cloud SQL Postgres 16 (`db_version`), private IP only, TLS required, daily backups (7 kept) + 7 days PITR                     |
| S3          | GCS bucket through the S3-compatible XML API (HMAC key); see the README for the two known gaps                                |
| secrets     | Secret Manager, `staging-<NAME>`, replicated in me-central2 only                                                              |
| images      | Artifact Registry `me-central2-docker.pkg.dev/<project>/baynun/{web,worker,worker-migrate}`                                   |
| CI identity | Workload Identity Federation: only `deploy-staging.yml` from `main`, in the `staging` environment, of this repository (by id) |

Production is the same set in its own project, named `baynun-production-*`, `production-<NAME>` secrets, see [Production on GCP](#production-on-gcp).

### First-time setup

Follow [`infra/gcp/README.md`](../../infra/gcp/README.md#first-time-apply): state bucket, first `terraform apply` (no Cloud Run yet), database user and HMAC key, secret values, second apply with `services_enabled = true`, DNS records, GitHub environment and variables, first deploy.

**Secrets:** Terraform creates the Secret Manager entries by name only; values are added with `gcloud secrets versions add` from a prompt (never on the command line, in a file, in Terraform state or in GitHub). The required set is the one in [Environment](#environment) marked **S** and "yes"; optional ones are mounted once listed in `optional_secrets_mounted`. Non-secret settings live in the Terraform variables `app_env` and `web_env` and become the services' plain env.

**DNS:** two records from `terraform output dns_records`: an `A` record from the domain to the load balancer's regional IP, and the `CNAME` that lets Certificate Manager issue the TLS certificate. Set the `STAGING_URL` repository variable only once the certificate is `ACTIVE`, or the post-deploy check fails.

### What the workflow does

1. Reads the live web service config (its plain env becomes the web image's build args) and records the live web revision and worker image.
2. Builds and pushes `web:staging-<sha>`, `worker:<sha>` and `worker-migrate:<sha>` from a checkout in `src/` (the build context; the Google auth credentials file stays outside it, `.dockerignore` excludes it too, and a step fails the build if one is in the context). The web build gets **throwaway random secrets**: the build only checks their format and its output does not depend on them, so CI never reads a real secret.
3. Points the migration job at the new image and runs it (step 2 above): `drizzle-kit migrate`, then `db:status`; the job fails on pending migrations or a pgvector older than 0.8.0.
4. Deploys the new web revision **without traffic**; Cloud Run marks it ready only once its `/api/health` startup probe passes (the `run.app` URL is closed: ingress internal + load balancer, so there is no pre-traffic URL to test).
5. Deploys the worker, moves 100% of web traffic to the new revision and checks `/api/health`, `/api/ready` and `/ar` on `STAGING_URL` (through the load balancer).

A failure or a cancelled run from step 4 on rolls back automatically (next section). Releases whose migrations need the app stopped or the old worker gone first (step 1 above, e.g. `0045`) are **not** safe for this pipeline: deploy those by hand with the same commands, in the order step 1 gives.

**Worker shutdown:** Cloud Run sends `SIGTERM` and stops an instance about 10 seconds later, so Terraform sets `WORKER_DRAIN_MS=8000` (default 30 s). A job still running at the deadline is claimed again after the deploy (`FOR UPDATE SKIP LOCKED` queue); watch the worker log for repeated failures of the same job after a deploy.

### Rollback on GCP

Automatic: when a check after the web deploy fails or the run is cancelled, the workflow moves web traffic back to the revision recorded in step 1 and redeploys the previous worker image. It never touches the database.

By hand (e.g. a problem found later):

```bash
REGION=me-central2
gcloud run revisions list --service baynun-staging-web --region $REGION   # pick the previous good one
gcloud run services update-traffic baynun-staging-web --region $REGION --to-revisions <revision>=100
gcloud run worker-pools describe baynun-staging-worker --region $REGION   # current image
gcloud artifacts docker images list me-central2-docker.pkg.dev/<project>/baynun/worker --include-tags
gcloud run worker-pools deploy baynun-staging-worker --region $REGION --image <previous worker image>
```

Artifact Registry keeps the 10 most recent versions of each image. Database: migrations are forward only. When the previous images do not work on the new schema, restore with Cloud SQL point-in-time recovery to a clone (`gcloud sql instances clone <instance> <new-instance> --point-in-time <RFC 3339 time>`), check it, then point `DATABASE_URL` at it (new secret version and a redeploy); see `go-live.md` [Rollback plan](go-live.md#rollback-plan).

### Production on GCP

**`CD / Deploy production`** ([`.github/workflows/deploy-production.yml`](../../.github/workflows/deploy-production.yml)) is the only workflow that deploys production. Nothing deploys it automatically.

- **Start:** Actions, `CD / Deploy production`, **Run workflow** from `main`, with the full commit SHA of a release that `CD / Deploy staging` deployed successfully.
- **Check job:** skips with a notice until the `PRODUCTION_*` repository variables exist ([`infra/gcp/README.md`](../../infra/gcp/README.md#production)); otherwise fails closed unless the `Production` environment requires the owner's review and allows `main` only (set both **before** the variables), and refuses a run not from `main`, a commit not on `main`, or a commit without a successful `CD / Deploy staging` run on `main` whose deploy job ran (not skipped).
- **Approval:** the deploy job runs in the `Production` GitHub environment; the owner (required reviewer) approves each run. WIF for the production project accepts only this workflow file, from `main`, in `Production`.
- **Deploy:** the same steps as [What the workflow does](#what-the-workflow-does), on `baynun-production-*` and `PRODUCTION_URL`: the release's images are built again for production (the web image inlines production's public settings), then migrate, no-traffic web revision, worker, traffic shift, smoke test through the load balancer, and automatic rollback on failure or cancellation.
- **Before you run it:** read the release's migrations (step 1); a release that is not safe for the pipeline is deployed by hand, as on staging.
- **Rollback by hand:** the [Rollback on GCP](#rollback-on-gcp) commands with `baynun-production-web` / `baynun-production-worker` and the production project; the run summary lists the previous web revision and worker image.

`CI / Publish db` (`publish-db.yml`) is not part of this path: production migrations run in the `baynun-production-migrate` job.

### PDPL: data stays in me-central2

- Every resource that stores customer data is created in me-central2 only, and Terraform refuses any other region: Cloud SQL and its backups (`backup_configuration.location`), the bucket (single region), Secret Manager (user-managed replication in me-central2 only), Artifact Registry, Cloud Run, the load balancer (regional, so TLS terminates in me-central2) and Cloud Logging (logs can carry personal data: the project's `_Default` sink is pointed at the me-central2 log bucket Terraform creates, README step 2; do it before any data arrives).
- The Terraform state bucket is created in me-central2 (README step 1). It holds resource configuration, not customer data or secret values.
- Images are built on GitHub-hosted runners: they hold code only, never data or real secrets.
- Leaving the region: the app's outbound calls (AI providers, Moyasar, email, Meta/WhatsApp) carry message data out by design; that transfer is the counsel question in #118, not an infrastructure setting.
- Backups and PITR follow the instance's region; a cross-region replica or export must not be added without the owner's and counsel's approval.

## Local dry run

Run on a developer machine against the local compose stack (Postgres on host port 54329, RustFS S3 on 19000), with the images on their own network and port so the shared compose containers are not touched. Test-format values only, with `URL=http://localhost:<port>` and `ALLOW_LOCAL_PRODUCTION=true` (both containers reach the host through `host.docker.internal`). After both containers start, `tooling/github/smoke/smoke.sh http://localhost:<port>` must pass.

Recorded result (2026-12-01, this PR, Docker Desktop on Windows):

- Image sizes as Docker Desktop reports them: web **249 MB**; worker **1.47 GB** (the previous single-stage worker image: 1.96 GB). The CI runner's Docker reports the unpacked size: web **352 MB**, worker **2.21 GB**. The worker carries the whole hoisted workspace `node_modules` (see the comment in its Dockerfile).
- Migrate and status from the worker image into a fresh scratch database on the local Postgres: `migrations applied successfully!`, then `Pending migrations: (none)`.
- Web and worker started side by side: both `healthy`, both run as `node`, no restarts. Web: `/api/health` 200, `/ar` and `/en` 200, `/ar/legal/privacy-policy` 200, `/widget.js` and `/_next/static` chunks 200, a sign-in with a wrong password 401 (the database answered), S3 endpoint reachable from the container. Worker log: `Starting Baynun background ingestion worker`.
- Guard: web without `BETTER_AUTH_SECRET` kept running and answered 500 on `/api/health` with the guard error in its log; worker without `MOYASAR_SECRET_KEY` exited at start with the guard error.
- Build secrets: the image was built with unique marker values for every secret; none of them appears in `docker history`, the image config or any layer.
- Against the shared local development database, whose migration history has diverged from this branch (rows applied from other branches), `drizzle-kit migrate` exited 1 **without an error message** (the same from a host checkout). Gate on the exit code and read the `db:status` output; never assume a silent run succeeded.
