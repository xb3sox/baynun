# Cloud Run: the web service, the worker pool and the migration job.
#
# Terraform owns their configuration (env, secrets, network, scaling); the
# deploy workflow (.github/workflows/deploy-<environment>.yml) owns the image and
# the traffic split, so those are ignored here after creation.
#
# Created only with services_enabled = true: a revision cannot start while a
# mounted secret has no value (README.md, first-time apply).

locals {
  image_base = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}"
}

resource "google_cloud_run_v2_service" "web" {
  count = var.services_enabled ? 1 : 0

  name     = "${local.name}-web"
  location = var.region
  # Only through the load balancer (lb.tf): run.app is closed, so no request
  # can skip it and choose its own X-Forwarded-For hop (TRUSTED_PROXY_PROVIDER=gcp-lb).
  ingress             = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  deletion_protection = var.deletion_protection

  template {
    service_account                  = google_service_account.web.email
    max_instance_request_concurrency = 80
    timeout                          = "60s"

    scaling {
      min_instance_count = var.web_min_instances
      max_instance_count = var.web_max_instances
    }

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.vpc.id
        subnetwork = google_compute_subnetwork.run.id
      }
    }

    containers {
      image = var.bootstrap_image

      ports {
        container_port = 3000
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      # Liveness only: /api/health does not touch the database.
      startup_probe {
        initial_delay_seconds = 0
        period_seconds        = 5
        timeout_seconds       = 3
        failure_threshold     = 24
        http_get {
          path = "/api/health"
          port = 3000
        }
      }

      liveness_probe {
        period_seconds    = 30
        timeout_seconds   = 5
        failure_threshold = 3
        http_get {
          path = "/api/health"
          port = 3000
        }
      }

      dynamic "env" {
        for_each = local.web_env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.mounted_secrets
        content {
          name = env.value
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app[env.value].secret_id
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      traffic,
      template[0].revision,
      template[0].containers[0].image,
    ]
  }

  depends_on = [google_secret_manager_secret_iam_member.web]
}

# The worker has no HTTP port, so it runs as a worker pool: always-allocated
# CPU, a fixed instance count, no request routing and no port probe.
resource "google_cloud_run_v2_worker_pool" "worker" {
  count = var.services_enabled ? 1 : 0

  name                = "${local.name}-worker"
  location            = var.region
  deletion_protection = var.deletion_protection

  scaling {
    scaling_mode          = "MANUAL"
    manual_instance_count = 1
  }

  template {
    service_account = google_service_account.worker.email

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.vpc.id
        subnetwork = google_compute_subnetwork.run.id
      }
    }

    containers {
      image = var.bootstrap_image

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
      }

      dynamic "env" {
        for_each = local.worker_env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.mounted_secrets
        content {
          name = env.value
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app[env.value].secret_id
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      instance_splits,
      template[0].revision,
      template[0].containers[0].image,
    ]
  }

  depends_on = [google_secret_manager_secret_iam_member.worker]
}

# Migrations: the worker Dockerfile's `migrate` target. Applies pending
# migrations, then fails unless db:status reports none pending and pgvector
# is 0.8.0 or later (docs/runbooks/deploy.md, step 2).
resource "google_cloud_run_v2_job" "migrate" {
  count = var.services_enabled ? 1 : 0

  name                = "${local.name}-migrate"
  location            = var.region
  deletion_protection = var.deletion_protection

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = google_service_account.migrate.email
      max_retries     = 0
      timeout         = "900s"

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = google_compute_network.vpc.id
          subnetwork = google_compute_subnetwork.run.id
        }
      }

      containers {
        image   = var.bootstrap_image
        command = ["sh", "-c"]
        args = [<<-EOT
          set -eu
          node /app/node_modules/drizzle-kit/bin.cjs migrate
          node --import tsx src/scripts/status.ts > /tmp/status.txt
          cat /tmp/status.txt
          grep -A1 "Pending migrations:" /tmp/status.txt | grep -q "(none)"
        EOT
        ]

        resources {
          limits = {
            cpu    = "1"
            memory = "1Gi"
          }
        }

        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app["DATABASE_URL"].secret_id
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].template[0].containers[0].image,
    ]
  }

  depends_on = [google_secret_manager_secret_iam_member.migrate]
}
