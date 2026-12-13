# Workload Identity Federation: GitHub Actions gets short-lived credentials
# for the deployer account. No service account key exists anywhere.
#
# Only tokens for this environment's deploy workflow file
# (deploy-<environment>.yml: deploy-staging.yml or deploy-production.yml) of
# this repository (matched by its numeric id), run from main, in a job of the
# var.github_environment environment, are accepted. Restrict that
# environment's deployment branches to main in GitHub too (README.md, step 7);
# for production, also require the owner's review.

resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "${local.name}-github"
  display_name              = "GitHub Actions (${var.environment})"

  depends_on = [google_project_service.apis]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  display_name                       = "GitHub OIDC"

  attribute_mapping = {
    "google.subject"          = "assertion.sub"
    "attribute.repository"    = "assertion.repository"
    "attribute.repository_id" = "assertion.repository_id"
    "attribute.environment"   = "assertion.environment"
    "attribute.ref"           = "assertion.ref"
    "attribute.workflow_ref"  = "assertion.job_workflow_ref"
  }

  attribute_condition = join(" && ", [
    "assertion.repository_id == \"${var.github_repository_id}\"",
    "assertion.environment == \"${var.github_environment}\"",
    "assertion.ref == \"refs/heads/main\"",
    "assertion.job_workflow_ref == \"${var.github_repository}/.github/workflows/${local.deploy_workflow}@refs/heads/main\"",
  ])

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }

  lifecycle {
    precondition {
      condition     = var.environment != "production" || var.github_environment == "Production"
      error_message = "Production deploys only through the \"Production\" GitHub environment (owner as required reviewer): set github_environment = \"Production\"."
    }
  }
}

resource "google_service_account_iam_member" "deployer_wif" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository_id/${var.github_repository_id}"
}
