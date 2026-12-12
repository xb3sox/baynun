# Wasil — Deployment

**Version:** 2.0.0  
**Date:** 2026-12-12  
**Status:** Pointer. The deploy procedure, topology and environment list live in [`runbooks/deploy.md`](runbooks/deploy.md); this page only summarizes them.

---

## 1. Topology

ADR-011: two containers (web = Next.js + Hono API, worker) with Postgres + pgvector and S3-compatible storage. Staging is on Google Cloud **me-central2 (Dammam)**, created by [`infra/gcp/`](../infra/gcp/README.md) (not applied to a real project yet); see [Google Cloud staging](runbooks/deploy.md#google-cloud-staging-me-central2) for the full resource table.

```mermaid
flowchart LR
    subgraph Staging ["Staging (Google Cloud me-central2)"]
        LB["Regional HTTPS load balancer"] --> Web["Cloud Run: web (Next.js + Hono API)"]
        Migrate["Cloud Run job: migrate"] --> Postgres
        Web --> Postgres[("Cloud SQL Postgres + pgvector")]
        Worker["Cloud Run worker pool: worker"] --> Postgres
        Web --> GCS[("GCS bucket (S3 XML API)")]
        Worker --> GCS
        Secrets["Secret Manager"] -.-> Web
        Secrets -.-> Worker
    end
```

There is no separate vector database: embeddings are stored in Postgres with pgvector (a dedicated vector store is deferred, see `ARCHITECTURE.md`).

---

## 2. Environment variables

The authoritative list (web build, web runtime, worker runtime, secrets, required) is [Environment](runbooks/deploy.md#environment) in the deploy runbook, generated from the env presets and the production-config guard. Formats and rules: `docs/OPERATIONS.md` section 4.

---

## 3. Deploy procedure

[`runbooks/deploy.md`](runbooks/deploy.md): build, migrate from the worker Dockerfile's `migrate` target, start web and worker, check `/api/health` and the worker health, roll back. On GCP the `CD / Deploy staging` workflow (`.github/workflows/deploy-staging.yml`) runs the same steps. The root `docker-compose.yml` is the local development stack only.

---

## 4. Go-live gate

Before the public launch, every item in [`runbooks/go-live.md`](runbooks/go-live.md) must pass with an evidence link: backups and a timed restore drill, error tracking, uptime alerts on `/api/health` and `/api/ready`, load test, security and accessibility passes, the production-config guard, migrations, the worker, Moyasar (sandbox run with test keys and production webhook verification), ZATCA, legal sign-off, WhatsApp acceptance and the rollback plan. Backups: [`BACKUP_AND_RESTORE.md`](BACKUP_AND_RESTORE.md).
