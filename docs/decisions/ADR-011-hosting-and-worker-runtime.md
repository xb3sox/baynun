# ADR-011: Hosting Target & Background Worker Runtime

## Status

Accepted (2026-11-17). Embedding default amendment proposed in ADR-014 (2026-12-08).

## Decision

Run MVP on a **single Docker host** (VPS / Coolify / Fly):

- **Web + API:** Next.js 16 + Hono API container (no serverless SSE timeout).
- **Database + Vector:** `pgvector/pgvector:pg18` (transactional relational + vector + FTS).
- **Object Storage:** S3-compatible (MinIO locally, S3/R2 in staging/prod).
- **Worker:** Dedicated Node.js polling worker container (`FOR UPDATE SKIP LOCKED` per ADR-008).
- **Billing & Quotas:** Org-level (`organization.id`) with hard monthly message and storage caps.
- **Default Models:** `gpt-4o-mini` (chat; `gpt-6-luna` since 2026-12-25, #136) + `text-embedding-3-small` (embeddings); refusal threshold calibrated on a 50-question golden set.
