# Baynun — Deployment & Environment Specification

> **Archived 2026-12-22 (#976).** Pointer page whose hosting claims are out of date (see [DECISIONS.md](../DECISIONS.md), 2026-12-20). Replaced by [runbooks/deploy.md](../runbooks/deploy.md) and [runbooks/supabase-vercel.md](../runbooks/supabase-vercel.md).

Purpose: pointer to the deploy runbook. Last reviewed: 2026-12-15.

**Version:** 2.0.0  
**Date:** 2026-12-12  
**Status:** Pointer. The source of truth is [`docs/runbooks/deploy.md`](../runbooks/deploy.md) (ADR-011); this page only gives the overview.

---

## 1. Environment topology

Staging runs on Google Cloud **me-central2 (Dammam)**, created by Terraform in [`infra/gcp/`](../../infra/gcp/README.md) and deployed by `CD / Deploy staging` (`.github/workflows/deploy-staging.yml`). Details: [Google Cloud staging (me-central2)](../runbooks/deploy.md#google-cloud-staging-me-central2).

```mermaid
flowchart LR
    subgraph StagingEnv ["Staging (Google Cloud me-central2)"]
        LB["Regional HTTPS Load Balancer"] --> Web["Cloud Run: web (Next.js + Hono API)"]
        Web --> Postgres[("Cloud SQL Postgres + pgvector")]
        Worker["Cloud Run worker pool: worker"] --> Postgres
        Migrate["Cloud Run job: migrate"] --> Postgres
        Web --> GCS[("GCS bucket (S3-compatible API)")]
        Worker --> GCS
        Web --> Secrets["Secret Manager"]
        Worker --> Secrets
    end
```

Vectors live in Postgres with pgvector (`packages/api/src/modules/knowledge/vector-store.ts`); there is no separate vector database. A dedicated vector store is deferred, see [`ARCHITECTURE.md`](../../ARCHITECTURE.md) and ADR-004. Chatwoot is an optional integration, not part of the deployed stack.

---

## 2. Environment variables

See [Environment](../runbooks/deploy.md#environment) in the deploy runbook: the full list, which image reads each variable, which are secrets and which the production guard requires. Formats: `docs/OPERATIONS.md` section 4. Templates: `.env.example` and `apps/web/.env.example`.

---

## 3. Deployment procedure

See [Deploy steps](../runbooks/deploy.md#deploy-steps) and [Rollback](../runbooks/deploy.md#rollback). The root `docker-compose.yml` is the local development stack only. Production deploys only through `CD / Deploy production` (`.github/workflows/deploy-production.yml`, GCP me-central2, owner approval in the `Production` environment); the old Vercel workflow is removed. `CI / Docker images` builds both images on pull requests without pushing them.

---

## 4. Go-live gate

Before the public launch, every item in [`docs/runbooks/go-live.md`](../runbooks/go-live.md) must pass with an evidence link. Backups and restore: [`BACKUP_AND_RESTORE.md`](../BACKUP_AND_RESTORE.md).
