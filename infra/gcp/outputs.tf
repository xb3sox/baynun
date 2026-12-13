output "github_variables" {
  description = "Repository variables for .github/workflows/deploy-<environment>.yml (README.md, step 7). Unprefixed for staging, PRODUCTION_* for production. None of them is a secret."
  value = {
    "${local.github_prefix}GCP_PROJECT_ID"                 = var.project_id
    "${local.github_prefix}GCP_REGION"                     = var.region
    "${local.github_prefix}GCP_WORKLOAD_IDENTITY_PROVIDER" = google_iam_workload_identity_pool_provider.github.name
    "${local.github_prefix}GCP_DEPLOY_SERVICE_ACCOUNT"     = google_service_account.deployer.email
    "${upper(var.environment)}_URL"                        = local.public_url
  }
}

output "dns_records" {
  description = "DNS records to create at the domain's DNS host: the A record routes traffic, the CNAME lets Google issue the TLS certificate."
  value = {
    web = {
      name = "${var.domain}."
      type = "A"
      data = google_compute_address.web.address
    }
    certificate = google_certificate_manager_dns_authorization.web.dns_resource_record[0]
  }
}

output "image_repository" {
  description = "Artifact Registry path the workflow pushes to."
  value       = local.image_base
}

output "secret_ids" {
  description = "Secret Manager ids to add values to (README.md, step 4)."
  value       = sort([for s in google_secret_manager_secret.app : s.secret_id])
}

output "storage_service_account" {
  description = "Create the S3 HMAC key for this account (README.md, step 3)."
  value       = google_service_account.storage.email
}

output "bucket" {
  description = "File bucket (S3_BUCKET)."
  value       = google_storage_bucket.files.name
}

output "database" {
  description = "Cloud SQL instance and private IP for DATABASE_URL."
  value = {
    instance   = google_sql_database_instance.db.name
    private_ip = google_sql_database_instance.db.private_ip_address
    database   = google_sql_database.app.name
  }
}

output "web_run_url" {
  description = "The web service's own run.app URL. Closed to the internet (ingress internal + load balancer); use the domain."
  value       = var.services_enabled ? google_cloud_run_v2_service.web[0].uri : null
}

output "log_bucket" {
  description = "Regional log bucket for the `_Default` sink (README.md, step 2)."
  value       = google_logging_project_bucket_config.logs.id
}
