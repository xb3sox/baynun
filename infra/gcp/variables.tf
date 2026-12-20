variable "project_id" {
  description = "GCP project that holds the environment (created by the owner, billing attached)."
  type        = string
}

variable "region" {
  description = "GCP region for every regional resource. me-central2 (Dammam) keeps data in Saudi Arabia (PDPL)."
  type        = string
  default     = "me-central2"

  validation {
    condition     = var.region == "me-central2"
    error_message = "Baynun data must stay in Saudi Arabia (PDPL): use me-central2 (Dammam)."
  }
}

variable "environment" {
  description = "Environment name, used in resource names (baynun-<environment>-*) and the deploy workflow WIF accepts (deploy-<environment>.yml): \"staging\" or \"production\"."
  type        = string
  default     = "staging"

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "Use \"staging\" or \"production\": each has its own deploy workflow (.github/workflows/deploy-<environment>.yml)."
  }
}

variable "domain" {
  description = "Public host name of the web app, e.g. staging.example.com. The app's URL becomes https://<domain>."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.domain))
    error_message = "Use a lowercase host name without scheme or path, e.g. staging.example.com."
  }
}

variable "github_repository" {
  description = "GitHub repository allowed to deploy, as owner/name. Only its workflows running in github_environment can impersonate the deployer."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "Use owner/name."
  }
}

variable "github_repository_id" {
  description = "Numeric id of github_repository (`gh api repos/<owner>/<name> --jq .id`). Trust is bound to the id, which a deleted and re-created repository with the same name does not get."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+$", var.github_repository_id))
    error_message = "Use the numeric repository id."
  }
}

variable "github_environment" {
  description = "GitHub Actions environment whose jobs may deploy: \"staging\" for deploy-staging.yml, \"Production\" (owner as required reviewer) for deploy-production.yml."
  type        = string
  default     = "staging"
}

variable "services_enabled" {
  description = "Create the Cloud Run web service, worker pool and migrate job. Keep false on the first apply: they read secrets that need a value first (README.md). Never set it back to false afterwards: that destroys the running services (deletion_protection then stops the apply)."
  type        = bool
  default     = false
}

variable "bootstrap_image" {
  description = "Image the Cloud Run resources start with, before the first deploy replaces it. Terraform ignores later image changes (the workflow owns them)."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "optional_secrets_mounted" {
  description = "Optional secrets (see secrets.tf) that already have a value and should be passed to web and worker. A listed secret without a value stops the deploy."
  type        = list(string)
  default     = []
}

variable "extra_secret_names" {
  description = "More Secret Manager entries to create (names only), e.g. GOOGLE_CLIENT_SECRET. Mount them with optional_secrets_mounted."
  type        = list(string)
  default     = []
}

variable "app_env" {
  description = "Non-secret settings for web, worker and the web image build (EMAIL_FROM, NODEMAILER_HOST, NODEMAILER_PORT, AI_CHAT_PROVIDER, ...). Never put a secret here: it is stored in plain text."
  type        = map(string)
  default     = {}
}

variable "web_env" {
  description = "Non-secret settings for the web service and image build only (CONTACT_EMAIL, NEXT_PUBLIC_*); NEXT_PUBLIC_POSTHOG_* also go to the worker."
  type        = map(string)
  default     = {}
}

variable "web_min_instances" {
  description = "Minimum web instances (0 lets staging scale to zero)."
  type        = number
  default     = 0
}

variable "web_max_instances" {
  description = "Maximum web instances."
  type        = number
  default     = 3
}

variable "db_version" {
  description = "Cloud SQL Postgres version. The app needs pgvector 0.8.0 or later (checked by db:status)."
  type        = string
  default     = "POSTGRES_16"
}

variable "db_tier" {
  description = "Cloud SQL machine tier."
  type        = string
  default     = "db-custom-1-3840"
}

variable "db_disk_size_gb" {
  description = "Initial Cloud SQL disk size in GB (grows automatically)."
  type        = number
  default     = 10
}

variable "db_backup_retention_days" {
  description = "Daily automated backups to keep."
  type        = number
  default     = 7
}

variable "db_pitr_days" {
  description = "Days of write-ahead log kept for point-in-time recovery (1-7)."
  type        = number
  default     = 7

  validation {
    condition     = var.db_pitr_days >= 1 && var.db_pitr_days <= 7
    error_message = "Cloud SQL keeps 1 to 7 days of write-ahead log."
  }
}

variable "deletion_protection" {
  description = "Protect Cloud SQL and the Cloud Run resources from `terraform destroy`."
  type        = bool
  default     = true
}

variable "lb_network_tier" {
  description = "Network tier of the load balancer address (PREMIUM or STANDARD)."
  type        = string
  default     = "PREMIUM"
}

variable "image_keep_count" {
  description = "Most recent image versions kept per package in Artifact Registry (rollback needs the previous ones)."
  type        = number
  default     = 10
}

variable "network_cidrs" {
  description = "Address ranges of the environment's VPC."
  type = object({
    run_egress  = string
    proxy_only  = string
    private_svc = string # Private services access range (Cloud SQL), a /20 or larger
  })
  default = {
    run_egress  = "10.10.0.0/24"
    proxy_only  = "10.10.2.0/23"
    private_svc = "10.20.0.0/20"
  }
}

variable "alert_emails" {
  description = "Email addresses that get every alert (monitoring.tf). Keep them in <environment>.tfvars, never in the repository."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for e in var.alert_emails : can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", e))])
    error_message = "Use plain email addresses."
  }
}

variable "alert_sms" {
  description = "Optional phone numbers (E.164, e.g. +9665XXXXXXXX) that get every alert by SMS. Keep them in <environment>.tfvars, never in the repository."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for n in var.alert_sms : can(regex("^\\+[1-9][0-9]{6,14}$", n))])
    error_message = "Use E.164 numbers, e.g. +966500000000."
  }
}

variable "db_max_connections" {
  description = "Cloud SQL max_connections, for the 80% connections alert. 100 is the Cloud SQL default for db_tier's 3.75 GB of memory; change both together."
  type        = number
  default     = 100
}

variable "worker_heartbeat_alert" {
  description = "Alert when the worker writes no `Worker heartbeat` line for 15 min. Turn on once a worker build with the heartbeat (#700) is deployed; before that it guards nothing."
  type        = bool
  default     = false
}
