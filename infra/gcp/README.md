# Baynun on Google Cloud (me-central2)

Purpose: Terraform for Google Cloud me-central2. Last reviewed: 2026-12-15.

Terraform for one Baynun environment (`staging` by default, or `production`) in **me-central2 (Dammam)**, so customer data stays in Saudi Arabia (PDPL, issue #135). The deploy workflows are [`.github/workflows/deploy-staging.yml`](../../.github/workflows/deploy-staging.yml) (every push to `main`) and [`.github/workflows/deploy-production.yml`](../../.github/workflows/deploy-production.yml) (manual, owner approval, see [Production](#production)); the release steps and rollback are in [`docs/runbooks/deploy.md`](../../docs/runbooks/deploy.md#google-cloud-staging-me-central2).

**Status:** `terraform fmt` and `terraform validate` pass. It has **not been applied** to a real project yet: the first apply is the real test.

## What it creates

| File            | Resources                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.tf`       | APIs; me-central2 log bucket; VPC with a Cloud Run egress subnet, a proxy-only subnet and private services access; Cloud SQL Postgres (private IP only, TLS required, daily backups + PITR); file bucket; Artifact Registry                                                                                                                                                                                                                           |
| `secrets.tf`    | Secret Manager entries (names only, replicated in me-central2 only) for every secret in `.env.example` plus `OPENAI_API_KEY`                                                                                                                                                                                                                                                                                                                          |
| `iam.tf`        | One service account per workload (web, worker, migrate, storage, deployer) with only the roles it uses                                                                                                                                                                                                                                                                                                                                                |
| `wif.tf`        | Workload Identity Federation: only `deploy-<environment>.yml` of `github_repository`, from `main`, in the `github_environment` GitHub environment (`staging` or `Production`) may act as the deployer. No service account key                                                                                                                                                                                                                         |
| `run.tf`        | Cloud Run web service, worker pool (always-on CPU, 1 instance) and migration job (only with `services_enabled = true`)                                                                                                                                                                                                                                                                                                                                |
| `lb.tf`         | Regional external HTTPS load balancer for `domain` with a Google-managed certificate (TLS terminates in me-central2); HTTP redirects to HTTPS                                                                                                                                                                                                                                                                                                         |
| `monitoring.tf` | Alert channels from `alert_emails` / `alert_sms`; uptime checks on `/api/health` and `/api/ready` (60 s, body has `"status":"ok"`) and their alerts (2 failed checks); load balancer 5xx above 1 % for 5 min; Cloud SQL CPU and disk above 80 % for 10 min, connections above 80 % of `db_max_connections`; worker log metrics with alerts on any error line and on a missing heartbeat (all but the Cloud SQL alerts need `services_enabled = true`) |

Names are `baynun-<environment>-*`. Use **one GCP project per environment** (and one state prefix each).

### Why the worker is a worker pool

A Cloud Run _service_ must answer HTTP on `$PORT`, or its startup probe fails; the worker has no HTTP server. A Cloud Run **worker pool** runs non-HTTP background workloads with CPU always allocated and a fixed instance count (1 here). Check that worker pools are offered in me-central2 before the second apply; if not, the fallback is a Cloud Run service with `cpu_idle = false`, `min_instance_count = 1` and a small HTTP health listener added to the worker (code change, separate issue).

### Files through S3 interop

The app's S3 client (`packages/storage/src/providers/s3/sdk.ts`, AWS SDK v3, path style) talks to the bucket through the GCS XML API at `https://storage.googleapis.com` with an HMAC key, `S3_REGION=auto`. The calls it makes are all supported there: presigned `PutObject` / `GetObject` / `DeleteObject` URLs (SigV4), `ListObjectsV2`, `DeleteObject`.

**Needs the app changes of #668 first** (merge it before applying this):

1. **Checksum parameters.** By default the SDK adds `x-amz-checksum-*` parameters to presigned URLs (an upload URL even carries the CRC32 of an empty body), which GCS does not implement. #668 sets `requestChecksumCalculation` / `responseChecksumValidation` to `WHEN_REQUIRED`; checked against local RustFS (presigned PUT, GET, DELETE and a list behave the same).
2. **Avatars from a private bucket.** The bucket enforces public access prevention, so `https://<bucket>.storage.googleapis.com/<path>` URLs cannot work. With `S3_PUBLIC_READ=false` (set in `main.tf`), avatars and logos are saved as `/api/avatars/<owner>/<file>`, which redirects to a short-lived signed URL (#668).
3. **Client IP.** `TRUSTED_PROXY_PROVIDER=gcp-lb` (#668) takes the second `X-Forwarded-For` hop from the right: the Google load balancer appends `<client>, <load balancer>`. The `forwarded` mode would rate-limit every visitor as the load balancer's IP. The web service's ingress is **internal + load balancer**, so no request reaches it without passing the load balancer (a direct one could choose that hop); `gcp-lb` must only be used with that ingress.
4. **Worker drain.** `WORKER_DRAIN_MS=8000` (#668) keeps the drain inside Cloud Run's ~10 s stop window.

## Before you start (owner)

- A GCP project with **billing** attached, and the `gcloud` CLI logged in as a project owner.
- Confirm that **Cloud Run (services, worker pools, jobs), Cloud SQL and Certificate Manager** are offered in me-central2 (issue #135). If not, stop: the fallback host is a decision for the owner.
- The **domain** for staging (e.g. `staging.<your domain>`) and access to its DNS.
- Terraform 1.6 or later.

## First-time apply

Run from this directory. Keep `staging.tfvars` and `backend.hcl` local (gitignored).

1. **State bucket** (versioned, in me-central2):

   ```bash
   PROJECT_ID=<your-project-id>
   gcloud storage buckets create "gs://$PROJECT_ID-tfstate" --project "$PROJECT_ID" \
     --location me-central2 --uniform-bucket-level-access --public-access-prevention
   gcloud storage buckets update "gs://$PROJECT_ID-tfstate" --versioning
   printf 'bucket = "%s-tfstate"\nprefix = "baynun/staging"\n' "$PROJECT_ID" > backend.hcl
   ```

2. **Everything except Cloud Run:** copy `staging.tfvars.example` to `staging.tfvars`, fill it in (keep `services_enabled = false`), then:

   ```bash
   terraform init -backend-config=backend.hcl
   terraform apply -var-file=staging.tfvars
   ```

   Commit the generated `.terraform.lock.hcl` in your PR. Cloud SQL takes about 10 minutes.

   Then route the project's logs to the me-central2 log bucket (they can carry personal data; the built-in `_Default` bucket is global):

   ```bash
   gcloud logging sinks update _Default \
     "logging.googleapis.com/$(terraform output -raw log_bucket)" --project "$PROJECT_ID"
   ```

3. **Database user and S3 key** (values go straight into Secret Manager, never into the state, a file or the shell history):

   ```bash
   INSTANCE=$(terraform output -json database | jq -r .instance)
   gcloud sql users create baynun --instance "$INSTANCE" --prompt-for-password
   # Users created this way belong to cloudsqlsuperuser, so migration 0016 can
   # CREATE EXTENSION vector.
   gcloud storage hmac create "$(terraform output -raw storage_service_account)"
   # Prints an access id and a secret, once: store them as S3_ACCESS_KEY_ID and
   # S3_SECRET_ACCESS_KEY in the next step.
   ```

4. **Secret values.** For each required secret (`required_secrets` in `secrets.tf`), add a version; the value is read from the prompt, not the command line:

   ```bash
   add_secret() { read -rsp "$1: " v && printf '%s' "$v" | gcloud secrets versions add "staging-$1" --data-file=- && unset v; echo; }
   add_secret DATABASE_URL            # postgresql://baynun:<password>@<private_ip>:5432/baynun?sslmode=require
   add_secret BETTER_AUTH_SECRET      # openssl rand -base64 32 (per environment)
   add_secret SECRETS_ENCRYPTION_KEY  # openssl rand -hex 32; losing it makes stored channel secrets unreadable
   add_secret S3_ACCESS_KEY_ID
   add_secret S3_SECRET_ACCESS_KEY
   add_secret NODEMAILER_USER
   add_secret NODEMAILER_PASSWORD
   add_secret MOYASAR_SECRET_KEY      # sk_test_... on staging
   add_secret MOYASAR_WEBHOOK_SECRET  # 16+ characters
   ```

   `<private_ip>` is `terraform output -json database | jq -r .private_ip`. The password needs URL encoding if it has special characters. Optional secrets (`OPENAI_API_KEY`, `CHATWOOT_*`, ...) get a value the same way and are then listed in `optional_secrets_mounted`.

5. **Cloud Run and the load balancer:** set `services_enabled = true` in `staging.tfvars`, then `terraform apply -var-file=staging.tfvars` again. The services start with a placeholder image until the first deploy. **Never set it back to `false`**: that plans to destroy the running services (with `deletion_protection` on, the apply fails instead).

6. **DNS:** create the two records from `terraform output dns_records` at the DNS host: the `A` record (domain to the load balancer IP) and the `CNAME` (certificate authorization). The certificate turns `ACTIVE` some minutes after both resolve: `gcloud certificate-manager certificates describe baynun-staging-web --location me-central2`.

7. **GitHub:** create the `staging` environment (Settings, Environments): set **Deployment branches** to `main` only (the WIF condition also requires `refs/heads/main` and the `deploy-staging.yml` workflow file), and add required reviewers if wanted. Then set the repository variables from `terraform output github_variables`:

   ```bash
   terraform output -json github_variables | jq -r 'to_entries[] | "\(.key) \(.value)"' |
     while read -r name value; do gh variable set "$name" --body "$value"; done
   ```

   None of them is a secret, and no GitHub secret is needed (WIF). Set `STAGING_URL` last, once the certificate is active: the deploy workflow skips cleanly until all four of `GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT` and `STAGING_URL` exist.

8. **First deploy:** run `CD / Deploy staging` from the Actions tab (or push to `main`).

## Production

Production is the same Terraform in **its own GCP project**, applied with `production.tfvars`; it differs only by its variables (`production.tfvars.example`): `environment = "production"`, `github_environment = "Production"`, one warm web instance and 14 daily backups with 7 days of PITR.

1. **GitHub `Production` environment first, before any `PRODUCTION_*` variable exists** (Settings, Environments): **Required reviewers** = the owner (leave **Prevent self-review** off when the owner also starts the runs, or they cannot approve their own), **Deployment branches** = **Selected branches** with exactly one rule, `main`. These two settings are what make every production deploy wait for the owner. `CD / Deploy production` reads them before each deploy and fails (closed) when the owner is not a required reviewer, the branch rule is not exactly `main`, or it cannot read them. Delete the old `VERCEL_*` secrets from it; the Vercel workflow is gone. `CI / Publish db` still reads that environment's `DATABASE_URL` secret: leave it unset (production migrates through the Cloud Run job) or delete the workflow.
2. **Project and state:** a second project (billing attached), then steps 1 to 6 above with production values: the state bucket `gs://<production-project>-tfstate` with `prefix = "baynun/production"` in `backend-production.hcl` (gitignored), `cp production.tfvars.example production.tfvars`, `terraform init -reconfigure -backend-config=backend-production.hcl`, and `-var-file=production.tfvars` on every `terraform apply`. Switch back to staging with `terraform init -reconfigure -backend-config=backend.hcl`; check `terraform output github_variables` names the project you expect before each apply, so staging and production state never mix. Secrets are named `production-<NAME>` (`add_secret` with `production-$1`); use a live Moyasar key only once G16 allows it.
3. **Variables** (only once step 1 is done): `terraform output github_variables` gives `PRODUCTION_GCP_PROJECT_ID`, `PRODUCTION_GCP_REGION`, `PRODUCTION_GCP_WORKLOAD_IDENTITY_PROVIDER`, `PRODUCTION_GCP_DEPLOY_SERVICE_ACCOUNT` and `PRODUCTION_URL`; set them with the same `gh variable set` loop (step 7). Set `PRODUCTION_URL` last, once the certificate is active; until all four required ones exist, `CD / Deploy production` skips with a notice.
4. **Deploy:** Actions, `CD / Deploy production`, **Run workflow** from `main` with the full SHA of a commit that `CD / Deploy staging` deployed successfully (the run's summary shows it). The `check` job refuses any other commit; the owner then approves the `Production` job. It builds that commit's images for production and runs the same migrate, no-traffic revision, traffic shift, smoke test and automatic rollback as staging.

WIF for production accepts only `deploy-production.yml` from `main` in `Production` (`wif.tf`; a `production` apply with any other `github_environment` fails), so the staging workflow can never reach production and vice versa.

## Alerts

`monitoring.tf` covers go-live gates G9 and G10 (`docs/runbooks/go-live.md`). Alerts go to every address in `alert_emails` and number in `alert_sms` (set them in `staging.tfvars` only). Each new email channel gets no verification step; each SMS number must be verified once in the console (Monitoring, Alerting, Edit notification channels).

- **Worker liveness:** Cloud Run worker pools publish no restart or health metric to alert on, so the worker alert is the `Worker heartbeat` log line (#700) going missing for 15 min (`google_logging_metric.worker_heartbeat`). Set `worker_heartbeat_alert = true` once a worker build with that line is deployed; before that there is no heartbeat to miss, so the alert guards nothing.
- **First apply:** alert policies on a new log-based metric can fail once with "Cannot find metric(s)" while the metric becomes visible; run `terraform apply` again.
- **Worker errors:** `google_logging_metric.worker_errors` counts the worker's error lines (plain text or the JSON `message` from #700); any occurrence alerts.
- **Send a test notification:** write one matching worker log line; the `worker error` alert reaches every channel within a few minutes, and closes by itself:

  ```bash
  PROJECT_ID=<your-project-id>
  curl -sS -X POST "https://logging.googleapis.com/v2/entries:write" \
    -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "Content-Type: application/json" \
    -d '{"entries":[{"logName":"projects/'"$PROJECT_ID"'/logs/alert-test","textPayload":"Baynun worker loop crashed (alert test)",
         "resource":{"type":"cloud_run_worker_pool","labels":{"project_id":"'"$PROJECT_ID"'","location":"me-central2","worker_pool_name":"baynun-staging-worker"}}}]}'
  ```

  Uptime alerts are tested for real in the G9 recipe (database unreachable makes `/api/ready` fail).

## Changing configuration

- **Non-secret settings** (`app_env`, `web_env`): edit `staging.tfvars`, `terraform apply`, then run the deploy workflow. The web image is built with these values (`NEXT_PUBLIC_*` are inlined at build time), and the workflow pins web traffic to the revision it tested, so a revision created by Terraform alone does not get traffic.
- **A secret value:** add a new version (step 4), then run the deploy workflow; revisions read `latest` when they start.
- **A new optional secret:** add its value, list it in `optional_secrets_mounted`, apply, deploy.

## Security notes

- The deployer can push images, deploy the three Cloud Run resources (`roles/run.developer` on each, `roles/run.viewer` on the project to describe them and poll operations), run the migration job and act as the three runtime accounts. It has no Secret Manager role and the workflow never reads a secret (the web image is built with throwaway values; the build output does not depend on them). **But** it can deploy code that runs as `web`, `worker` or `migrate`, which read secrets, so treat a compromised deployer as able to reach them. That is why WIF only accepts the environment's own deploy workflow from `main` in its GitHub environment (`staging`, or `Production` with the owner as required reviewer), matched by repository id.
- Only the `migrate` account reads `DATABASE_URL` alone; web and worker read the mounted secrets; the `storage` account has object access to the one bucket and no workload runs as it.
- Cloud SQL has no public IP. Cloud Run reaches it over Direct VPC egress (`PRIVATE_RANGES_ONLY`; other traffic goes straight out).
- The web service's `run.app` URL is closed (ingress internal + load balancer). The workflow therefore cannot test a revision before it gets traffic: Cloud Run's startup probe (`/api/health`) gates the new revision, and the smoke test runs through the load balancer right after the traffic shift, with an automatic rollback on failure. Expect up to a few minutes of a bad release on staging in the worst case.
- `TRUSTED_PROXY_PROVIDER=gcp-lb`: verify on staging that rate limits see the client IP behind the load balancer (`docs/OPERATIONS.md`).
