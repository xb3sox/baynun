# Baynun — Backup, Recovery & Disaster Restoration Guide

Purpose: backups and restore drills. Last reviewed: 2026-12-15.

**Version:** 1.2.0  
**Date:** 2026-12-12  
**Status:** Backups are defined as code for Google Cloud staging in me-central2 ([`infra/gcp/`](../infra/gcp/README.md), #134, #135) but **not applied or drilled yet**. The drills are launch gates G5–G7 in [`runbooks/go-live.md`](runbooks/go-live.md) (#142), which has the detailed drill steps.

---

## 1. Objectives (targets)

| Objective                      | Target   | Status                                                                                                                                                                                                      |
| :----------------------------- | :------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recovery Point Objective (RPO) | < 1 hour | Supabase point-in-time recovery, once the project is on a [paid plan](runbooks/supabase-vercel.md#7-free-plan-limits) (before launch); on Google Cloud, Cloud SQL (section 3.1). Not drilled yet (G5, #142) |
| Recovery Time Objective (RTO)  | < 30 min | Planned: a timed restore drill is go-live gate G5 (#142)                                                                                                                                                    |

---

## 2. What holds data

| Store                    | Holds                                                                                                     | Evidence                                                                                                            |
| :----------------------- | :-------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------ |
| PostgreSQL 18 + pgvector | Users, workspaces, billing, agents, conversations, audit events, **and knowledge chunks with embeddings** | `docker-compose.yml` (`pgvector/pgvector:pg18`), `packages/db/src/schema/knowledge.ts`                              |
| S3-compatible storage    | Uploaded source documents, chat attachments, audit exports                                                | `packages/storage/`, `packages/api/src/modules/knowledge/router.ts`, `packages/api/src/modules/chat/attachments.ts` |
| `SECRETS_ENCRYPTION_KEY` | Key for encrypted tool secrets and WhatsApp tokens; restored data is unreadable without it                | `packages/api/src/modules/tools/secrets-vault.ts`                                                                   |

There is no separate vector database: backing up Postgres backs up the vectors.

---

## 3. Backup procedures

### 3.1 PostgreSQL (includes vectors)

Cloud SQL `google_sql_database_instance.db` in [`infra/gcp/main.tf`](../infra/gcp/main.tf) (`backup_configuration`):

- Daily automated backups at 23:00 UTC (02:00 Riyadh), stored in me-central2; `db_backup_retention_days` kept (default 7).
- Point-in-time recovery on, with `db_pitr_days` of write-ahead log (default 7). This is what meets the 1-hour RPO.
- Restore by cloning to a point in time: `gcloud sql instances clone <instance> <new-instance> --point-in-time <RFC 3339 time>` ([`runbooks/deploy.md`](runbooks/deploy.md#rollback-on-gcp)).

Host-independent fallback (a nightly dump alone gives up to 24 h RPO):

```bash
# Logical dump (custom format)
pg_dump -U baynun -d baynun -F c -b -v -f /backups/postgres_$(date +%Y%m%d_%H%M%S).dump
```

### 3.2 S3 source documents

GCS bucket `google_storage_bucket.files` in [`infra/gcp/main.tf`](../infra/gcp/main.tf): object versioning on; noncurrent versions are kept 30 days, then deleted. Single region (me-central2); no cross-region copy without the owner's and counsel's approval (PDPL, see [`runbooks/deploy.md`](runbooks/deploy.md#pdpl-data-stays-in-me-central2)). Drill: go-live gate G6 (#142).

### 3.3 Encryption key

`SECRETS_ENCRYPTION_KEY` lives in Secret Manager ([`infra/gcp/secrets.tf`](../infra/gcp/secrets.tf)). The owner escrows a copy outside Google Cloud and checks its SHA-256 against Secret Manager; the restore drill uses that copy (go-live gate G7, #142).

---

## 4. Restoration

1. **Restore PostgreSQL** (restores relational data and pgvector embeddings together): on Cloud SQL, clone to a point in time (section 3.1); with a dump:
   ```bash
   pg_restore -U baynun -d baynun -v /backups/postgres_latest.dump
   ```
   The pgvector extension must exist in the target database. Run the restore checks in [`runbooks/go-live.md`](runbooks/go-live.md#postgres-backup-and-restore-drill).
2. **Restore S3 objects** from versioning or the copy (recipe in the runbook).
3. **Re-embedding fallback:** embeddings can be regenerated per agent from the stored chunk text with `POST …/migrate-embeddings` (`packages/api/src/modules/knowledge/router.ts`, `packages/api/src/modules/knowledge/embedding-migration.ts`). A one-shot script that re-embeds every workspace is not built; planned with embedding provenance (#199).

Drill steps and restore checks: [`runbooks/go-live.md`](runbooks/go-live.md) (G5–G7, [Postgres](runbooks/go-live.md#postgres-backup-and-restore-drill), [S3](runbooks/go-live.md#s3-bucket-backup-and-restore)).
