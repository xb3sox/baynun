locals {
  name       = "baynun-${var.environment}"
  public_url = "https://${var.domain}"

  # The only GitHub workflow WIF accepts (wif.tf), and the prefix of the
  # repository variables it reads (outputs.tf): staging keeps the unprefixed
  # names, any other environment gets <ENVIRONMENT>_ (PRODUCTION_GCP_PROJECT_ID).
  deploy_workflow = "deploy-${var.environment}.yml"
  github_prefix   = var.environment == "staging" ? "" : "${upper(var.environment)}_"

  # Settings every runtime (web, worker) and the web image build share.
  # Secrets never go here: they come from Secret Manager (secrets.tf).
  base_env = {
    URL                    = local.public_url
    BETTER_AUTH_URL        = local.public_url
    TRUSTED_PROXY_PROVIDER = "gcp-lb" # client = second X-Forwarded-For hop from the right
    S3_PUBLIC_READ         = "false"  # the bucket is private: avatars via /api/avatars/*
    S3_BUCKET              = google_storage_bucket.files.name
    S3_ENDPOINT            = "https://storage.googleapis.com"
    S3_REGION              = "auto"
  }

  worker_env = merge(local.base_env, {
    # Cloud Run stops an instance about 10 s after SIGTERM.
    WORKER_DRAIN_MS = "8000"
    # One JSON line per log entry with `severity`, for Cloud Logging (#700).
    LOG_FORMAT = "json"
    }, var.app_env, {
    # Worker errors go to the web app's PostHog project (#702).
    for k, v in var.web_env : k => v if startswith(k, "NEXT_PUBLIC_POSTHOG_")
  })
  web_env = merge(local.base_env, {
    NEXT_PUBLIC_URL = local.public_url
    LOG_FORMAT      = "json"
  }, var.app_env, var.web_env)
}

resource "google_project_service" "apis" {
  for_each = toset([
    "artifactregistry.googleapis.com",
    "certificatemanager.googleapis.com",
    "compute.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "monitoring.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "servicenetworking.googleapis.com",
    "sqladmin.googleapis.com",
    "storage.googleapis.com",
    "sts.googleapis.com",
  ])

  service            = each.value
  disable_on_destroy = false
}

# ---------------------------------------------------------------------------
# Network: Cloud Run reaches Cloud SQL over private IP (Direct VPC egress);
# Cloud SQL has no public IP.

resource "google_compute_network" "vpc" {
  name                    = local.name
  auto_create_subnetworks = false

  depends_on = [google_project_service.apis]
}

resource "google_compute_subnetwork" "run" {
  name                     = "${local.name}-run"
  network                  = google_compute_network.vpc.id
  region                   = var.region
  ip_cidr_range            = var.network_cidrs.run_egress
  private_ip_google_access = true
}

# Required by the regional external Application Load Balancer (lb.tf).
resource "google_compute_subnetwork" "proxy_only" {
  name          = "${local.name}-proxy-only"
  network       = google_compute_network.vpc.id
  region        = var.region
  ip_cidr_range = var.network_cidrs.proxy_only
  purpose       = "REGIONAL_MANAGED_PROXY"
  role          = "ACTIVE"
}

resource "google_compute_global_address" "private_services" {
  name          = "${local.name}-private-services"
  network       = google_compute_network.vpc.id
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  address       = split("/", var.network_cidrs.private_svc)[0]
  prefix_length = tonumber(split("/", var.network_cidrs.private_svc)[1])
}

resource "google_service_networking_connection" "private_services" {
  network                 = google_compute_network.vpc.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.private_services.name]
}

# ---------------------------------------------------------------------------
# Cloud SQL for PostgreSQL with pgvector (the `vector` extension is created by
# migration 0016). Private IP only, TLS required, daily backups + PITR.

resource "google_sql_database_instance" "db" {
  name                = "${local.name}-db"
  region              = var.region
  database_version    = var.db_version
  deletion_protection = var.deletion_protection

  settings {
    tier              = var.db_tier
    edition           = "ENTERPRISE"
    availability_type = "ZONAL"
    disk_type         = "PD_SSD"
    disk_size         = var.db_disk_size_gb
    disk_autoresize   = true

    deletion_protection_enabled = var.deletion_protection

    ip_configuration {
      ipv4_enabled                                  = false
      private_network                               = google_compute_network.vpc.id
      ssl_mode                                      = "ENCRYPTED_ONLY"
      enable_private_path_for_google_cloud_services = false
    }

    backup_configuration {
      enabled                        = true
      start_time                     = "23:00" # UTC = 02:00 Riyadh
      location                       = var.region
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = var.db_pitr_days

      backup_retention_settings {
        retained_backups = var.db_backup_retention_days
        retention_unit   = "COUNT"
      }
    }

    maintenance_window {
      day          = 5 # Friday
      hour         = 0 # UTC = 03:00 Riyadh
      update_track = "stable"
    }

    insights_config {
      query_insights_enabled = true
    }

    database_flags {
      name  = "log_min_duration_statement"
      value = "1000"
    }
  }

  depends_on = [google_service_networking_connection.private_services]
}

resource "google_sql_database" "app" {
  name     = "baynun"
  instance = google_sql_database_instance.db.name
}

# The app user (and its password) is created by hand, so the password never
# enters the Terraform state: see README.md "Database user".

# ---------------------------------------------------------------------------
# Files: a private GCS bucket the app reaches through the S3-compatible XML
# API with an HMAC key of the storage service account (iam.tf).

resource "google_storage_bucket" "files" {
  name                        = "${var.project_id}-${local.name}-files"
  location                    = upper(var.region)
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  versioning {
    enabled = true
  }

  # Noncurrent versions are kept for recovery, then removed.
  lifecycle_rule {
    condition {
      days_since_noncurrent_time = 30
      with_state                 = "ARCHIVED"
    }
    action {
      type = "Delete"
    }
  }

  # Browsers upload and download with presigned URLs (packages/storage).
  cors {
    origin          = [local.public_url]
    method          = ["GET", "HEAD", "PUT", "DELETE"]
    response_header = ["Content-Type", "Content-Length", "ETag"]
    max_age_seconds = 3600
  }

  depends_on = [google_project_service.apis]
}

# ---------------------------------------------------------------------------
# Artifact Registry: web, worker and worker-migrate images.

resource "google_artifact_registry_repository" "images" {
  repository_id = "baynun"
  location      = var.region
  format        = "DOCKER"
  description   = "Baynun container images"

  cleanup_policy_dry_run = false

  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = var.image_keep_count
    }
  }

  cleanup_policies {
    id     = "delete-old"
    action = "DELETE"
    condition {
      older_than = "2592000s" # 30 days
    }
  }

  depends_on = [google_project_service.apis]
}

# ---------------------------------------------------------------------------
# Logs can carry personal data: keep them in me-central2. Point the project's
# `_Default` sink at this bucket once (README.md, step 2); Terraform cannot
# take over that built-in sink.

resource "google_logging_project_bucket_config" "logs" {
  project        = var.project_id
  location       = var.region
  bucket_id      = "${local.name}-logs"
  retention_days = 30
}
