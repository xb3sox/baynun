locals {
  # Every secret in the root .env.example, plus OPENAI_API_KEY (apps/web/.env.example).
  # Terraform creates the entries only; values are added by hand (README.md)
  # and never enter this repository or the Terraform state.

  # Needed by the production-config guard (packages/api/src/production-config.ts):
  # web and worker refuse to start without them. Moyasar is the billing provider.
  required_secrets = [
    "DATABASE_URL",
    "BETTER_AUTH_SECRET",
    "SECRETS_ENCRYPTION_KEY",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
    "NODEMAILER_USER",
    "NODEMAILER_PASSWORD",
    "MOYASAR_SECRET_KEY",
    "MOYASAR_WEBHOOK_SECRET",
  ]

  # Optional integrations: passed to web and worker only once listed in
  # var.optional_secrets_mounted (a mounted secret needs a value).
  optional_secrets = concat([
    "OPENAI_API_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "SHOPIFY_CLIENT_SECRET",
    "SALLA_CLIENT_SECRET",
    "SALLA_WEBHOOK_SECRET",
    "ZID_CLIENT_SECRET",
    "ZID_WEBHOOK_SECRET",
    "EMAIL_INBOUND_SIGNING_SECRET",
    "META_APP_SECRET",
    "META_WEBHOOK_VERIFY_TOKEN",
    "CHATWOOT_WEBHOOK_SECRET",
    "CHATWOOT_API_TOKEN",
    "OTEL_EXPORTER_OTLP_HEADERS",
  ], var.extra_secret_names)

  all_secrets     = toset(concat(local.required_secrets, local.optional_secrets))
  mounted_secrets = toset(concat(local.required_secrets, var.optional_secrets_mounted))
}

resource "google_secret_manager_secret" "app" {
  for_each = local.all_secrets

  # Secret ids are per project; the environment prefix keeps several
  # environments apart if they ever share one.
  secret_id = "${var.environment}-${each.value}"

  # Stored in me-central2 only (PDPL).
  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.apis]

  lifecycle {
    precondition {
      condition     = length(setsubtract(toset(var.optional_secrets_mounted), local.all_secrets)) == 0
      error_message = "optional_secrets_mounted lists a name that is not a known secret (add it to extra_secret_names)."
    }
  }
}
