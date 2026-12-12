# Wasil — Backup, Recovery & Disaster Restoration Guide

**Version:** 1.2.0  
**Date:** 2026-12-12  
**Status:** Staging is on Google Cloud me-central2 (#135). Its backups are defined in [`infra/gcp/main.tf`](../infra/gcp/main.tf), but that setup **has not been applied to a real project yet** and **no restore has been drilled**. The drills are launch gates G5–G7 in [`runbooks/go-live.md`](runbooks/go-live.md) (#142), which has the detailed steps.

---

## 1. Objectives (targets)

| Objective                      | Target   | Status                                                            |
| :----------------------------- | :------- | :---------------------------------------------------------------- |
| Recovery Point Objective (RPO) | < 1 hour | Cloud SQL PITR (section 3.1); evidenced by go-live gate G5 (#142) |
| Recovery Time Objective (RTO)  | < 30 min | Planned: a timed restore drill is go-live gate G5 (#142)          |

---

## 2. What holds data

| Store                    | Holds                                                                                                     | Evidence                                                                                                                        |
| :----------------------- | :-------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------ |
| PostgreSQL + pgvector    | Users, workspaces, billing, agents, conversations, audit events, **and knowledge chunks with embeddings** | Cloud SQL in `infra/gcp/main.tf` (local: `docker-compose.yml`, `pgvector/pgvector:pg18`), `packages/db/src/schema/knowledge.ts` |
| S3-compatible storage    | Uploaded source documents, chat attachments, audit exports                                                | `packages/storage/`, `packages/api/src/modules/knowledge/router.ts`, `packages/api/src/modules/chat/attachments.ts`             |
| `SECRETS_ENCRYPTION_KEY` | Key for encrypted tool secrets and WhatsApp tokens; restored data is unreadable without it                | `packages/api/src/modules/tools/secrets-vault.ts`                                                                               |

There is no separate vector database: backing up Postgres backs up the vectors.

---

## 3. Backup procedures

### 3.1 PostgreSQL (includes vectors)

Cloud SQL (`google_sql_database_instance.db` in `infra/gcp/main.tf`):

- Automated daily backups at 23:00 UTC (02:00 Riyadh), stored in me-central2; the last `db_backup_retention_days` (default 7) are kept.
- Point-in-time recovery on, with `db_pitr_days` (default 7) days of transaction logs. PITR is what meets the 1-hour RPO; the daily backup alone gives up to 24 h.

Host-independent fallback (logical copy, used by the go-live drill):

```bash
# Logical dump (custom format)
pg_dump -U wasil -d wasil -F c -b -v -f /backups/postgres_$(date +%Y%m%d_%H%M%S).dump
```

### 3.2 S3 source documents

GCS bucket `google_storage_bucket.files` (`infra/gcp/main.tf`): object versioning on, and noncurrent versions are deleted 30 days after they become noncurrent, so a deleted or overwritten object can be restored for 30 days. No cross-region replication (data stays in me-central2). Drill: go-live gate G6 (#142).

### 3.3 Encryption key

`SECRETS_ENCRYPTION_KEY` lives in Secret Manager (`staging-SECRETS_ENCRYPTION_KEY`, `infra/gcp/secrets.tf`). Escrow a copy outside the Google Cloud project (second secret store or offline) and use that copy in the restore drill: go-live gate G7 (#142), owner action, not done yet.

---

## 4. Restoration

1. **Restore PostgreSQL** (restores relational data and pgvector embeddings together). On Cloud SQL, clone the instance to a point in time (PITR) or restore a daily backup into a new instance. From a logical dump:
   ```bash
   pg_restore -U wasil -d wasil -v /backups/postgres_latest.dump
   ```
   The pgvector extension must exist in the target database. Run the restore checks in [`runbooks/go-live.md`](runbooks/go-live.md#postgres-backup-and-restore-drill).
2. **Restore S3 objects** from their noncurrent versions, as they existed at the database's recovery point ([recipe](runbooks/go-live.md#s3-bucket-backup-and-restore)).
3. **Re-embedding fallback:** embeddings can be regenerated per agent from the stored chunk text with `POST …/migrate-embeddings` (`packages/api/src/modules/knowledge/router.ts`, `packages/api/src/modules/knowledge/embedding-migration.ts`). A one-shot script that re-embeds every workspace is not built; planned with embedding provenance (#199).
