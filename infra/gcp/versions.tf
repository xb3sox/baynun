terraform {
  required_version = ">= 1.6"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.0"
    }
  }

  # Partial configuration: the state bucket is passed at init time
  # (`terraform init -backend-config=backend.hcl`, see README.md), so no
  # project or owner detail is committed.
  backend "gcs" {}
}

provider "google" {
  project = var.project_id
  region  = var.region

  default_labels = {
    app         = "baynun"
    environment = var.environment
    managed-by  = "terraform"
  }
}
