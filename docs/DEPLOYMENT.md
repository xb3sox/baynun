# Wasil — Deployment & Environment Specification

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Target Environments:** Local Development, Staging (Docker / Cloud), Production  
**Status:** Approved for Phase 0 Review

---

## 1. Environment Topology & Infrastructure Architecture

```mermaid
flowchart LR
    subgraph StagingEnv ["Staging Environment (AWS / Docker / Cloud)"]
        ALB["Application Load Balancer"] --> Web["Next.js Web / Hono API Service"]
        Web --> Postgres[("PostgreSQL 18 DB")]
        Web --> Qdrant[("Qdrant Vector DB")]
        Web --> S3[("S3 Storage / Cloudflare R2")]
        Web --> Docling["Docling Parsing Container"]
        Web --> Chatwoot["Chatwoot CE Instance"]
    end
```

---

## 2. Environment Variables & Secret Configuration

The repository requires the following variables defined in `.env` (derived from `.env.example` and module env schemas):

### 2.1 Core Foundations

```env
NODE_ENV="production" # or "development"
PRODUCT_NAME="Wasil"
URL="https://app.staging.wasil.ai"
DEFAULT_LOCALE="en"

# Database & Cache
DATABASE_URL="postgresql://user:password@db-host:5432/wasil"

# Better Auth
BETTER_AUTH_SECRET="<32-byte-random-secret>"
BETTER_AUTH_URL="https://app.staging.wasil.ai"
```

### 2.2 Storage & S3

```env
STORAGE_PROVIDER="s3"
S3_ACCESS_KEY_ID="<key>"
S3_SECRET_ACCESS_KEY="<secret>"
S3_BUCKET="wasil-staging-assets"
S3_REGION="us-east-1"
S3_ENDPOINT="" # blank for AWS, or Cloudflare R2 / MinIO endpoint
```

### 2.3 AI & Vector Storage

```env
# Vector Engine
VECTOR_STORE_PROVIDER="qdrant" # "qdrant" or "pgvector"
QDRANT_URL="http://qdrant:6333"
QDRANT_API_KEY="<secret>"

# Model Gateway Providers
OPENAI_API_KEY="sk-..."
ANTHROPIC_API_KEY="sk-ant-..."
GOOGLE_GENERATIVE_AI_API_KEY="AIza..."

# Document Parsing Service
DOCLING_SERVICE_URL="http://docling:5001"
```

### 2.4 External Helpdesk (Chatwoot)

```env
CHATWOOT_BASE_URL="https://support.staging.wasil.ai"
CHATWOOT_API_ACCESS_TOKEN="<token>"
CHATWOOT_ACCOUNT_ID="1"
CHATWOOT_WEBHOOK_SECRET="<secret>"
```

---

## 3. Staging Deployment Procedure

Superseded by [`docs/runbooks/deploy.md`](runbooks/deploy.md) (ADR-011: one Docker host running `apps/web/Dockerfile` and `apps/worker/Dockerfile`): build, migrate from the worker Dockerfile's `migrate` target (`wasil-worker-migrate:<sha>`; the worker image has production dependencies only), start web and worker, check `/api/health` and the worker health. There is no `docker-compose.staging.yml`; the root `docker-compose.yml` is the local development stack only. Production deploys only through `CD / Deploy production` (`.github/workflows/deploy-production.yml`, GCP me-central2, owner approval in the `Production` environment); the old Vercel workflow is removed. `CI / Docker images` builds both images on pull requests without pushing them.

---

## 4. Go-live gate

Before the public launch, every item in [`docs/runbooks/go-live.md`](runbooks/go-live.md) must pass with an evidence link: backups and a timed restore drill, error tracking, uptime alerts on `/api/health` and `/api/ready`, load test, security and accessibility passes, the production-config guard, migrations, the worker, Moyasar (sandbox run with test keys and production webhook verification), ZATCA, legal sign-off, WhatsApp acceptance and the rollback plan. For launch purposes the runbook supersedes this document's Qdrant stack description (vectors live in Postgres with pgvector).
