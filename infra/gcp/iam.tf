# One service account per workload, each with only what it uses.
#
#   web      runs the Cloud Run web service: reads the mounted secrets, writes logs
#   worker   runs the Cloud Run worker pool: same
#   migrate  runs the migration job: reads DATABASE_URL only, writes logs
#   storage  owns the HMAC key the app uses for the bucket (S3 interop); no
#            workload runs as it
#   deployer impersonated by GitHub Actions (wif.tf): pushes images, deploys
#            the three Cloud Run resources, runs the migration job. It has no
#            Secret Manager role, but it can deploy code that runs as web,
#            worker or migrate, which do read secrets: treat it as able to
#            reach them, and guard it with WIF's main-only condition and the
#            GitHub environment's protection rules (`staging`, or
#            `Production` with the owner as required reviewer).

resource "google_service_account" "web" {
  account_id   = "${local.name}-web"
  display_name = "Baynun ${var.environment} web (Cloud Run)"
}

resource "google_service_account" "worker" {
  account_id   = "${local.name}-worker"
  display_name = "Baynun ${var.environment} worker (Cloud Run worker pool)"
}

resource "google_service_account" "migrate" {
  account_id   = "${local.name}-migrate"
  display_name = "Baynun ${var.environment} migrations (Cloud Run job)"
}

resource "google_service_account" "storage" {
  account_id   = "${local.name}-storage"
  display_name = "Baynun ${var.environment} file storage (HMAC key owner)"
}

resource "google_service_account" "deployer" {
  account_id   = "${local.name}-deployer"
  display_name = "Baynun ${var.environment} deployer (GitHub Actions)"
}

locals {
  runtime_accounts = {
    web     = google_service_account.web.email
    worker  = google_service_account.worker.email
    migrate = google_service_account.migrate.email
  }
}

# Logs and metrics.
resource "google_project_iam_member" "runtime_logging" {
  for_each = local.runtime_accounts

  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${each.value}"
}

resource "google_project_iam_member" "runtime_metrics" {
  for_each = local.runtime_accounts

  project = var.project_id
  role    = "roles/monitoring.metricWriter"
  member  = "serviceAccount:${each.value}"
}

# Secrets: web and worker read the mounted ones, migrate only DATABASE_URL.
resource "google_secret_manager_secret_iam_member" "web" {
  for_each = local.mounted_secrets

  secret_id = google_secret_manager_secret.app[each.value].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.web.email}"
}

resource "google_secret_manager_secret_iam_member" "worker" {
  for_each = local.mounted_secrets

  secret_id = google_secret_manager_secret.app[each.value].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.worker.email}"
}

resource "google_secret_manager_secret_iam_member" "migrate" {
  secret_id = google_secret_manager_secret.app["DATABASE_URL"].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.migrate.email}"
}

# Bucket objects only (no bucket admin, no IAM changes).
resource "google_storage_bucket_iam_member" "storage_objects" {
  bucket = google_storage_bucket.files.name
  role   = "roles/storage.objectUser"
  member = "serviceAccount:${google_service_account.storage.email}"
}

# Deployer: push images to this repository only.
resource "google_artifact_registry_repository_iam_member" "deployer_push" {
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.deployer.email}"
}

# Deployer: read-only on Cloud Run project-wide (describe, poll operations),
# developer on the three resources only.
resource "google_project_iam_member" "deployer_run_viewer" {
  project = var.project_id
  role    = "roles/run.viewer"
  member  = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_cloud_run_v2_service_iam_member" "deployer_web" {
  count = var.services_enabled ? 1 : 0

  name     = google_cloud_run_v2_service.web[0].name
  location = var.region
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_cloud_run_v2_worker_pool_iam_member" "deployer_worker" {
  count = var.services_enabled ? 1 : 0

  name     = google_cloud_run_v2_worker_pool.worker[0].name
  location = var.region
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_cloud_run_v2_job_iam_member" "deployer_migrate" {
  count = var.services_enabled ? 1 : 0

  name     = google_cloud_run_v2_job.migrate[0].name
  location = var.region
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deployer.email}"
}

# Deployer: deploy revisions that run as the runtime accounts (actAs), and
# nothing else (no project-wide serviceAccountUser).
resource "google_service_account_iam_member" "deployer_act_as" {
  for_each = {
    web     = google_service_account.web.name
    worker  = google_service_account.worker.name
    migrate = google_service_account.migrate.name
  }

  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

# The public web app: anyone may invoke the web service (it is a website).
resource "google_cloud_run_v2_service_iam_member" "web_public" {
  count = var.services_enabled ? 1 : 0

  name     = google_cloud_run_v2_service.web[0].name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}
