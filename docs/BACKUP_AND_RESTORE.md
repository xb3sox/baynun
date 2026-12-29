# Baynun — Backup, Recovery & Disaster Restoration Guide

Purpose: backups and restore drills. Last reviewed: 2026-12-24.

**Version:** 2.0.0  
**Date:** 2026-12-24  
**Status:** for Supabase (`eu-west-1`). **No drill has been run on the live project yet**; a small rehearsal from the test project is in [section 4](#4-restoration). Drills are go-live gates G5–G7 in [`runbooks/go-live.md`](runbooks/go-live.md) (#1041). Google Cloud steps: [Later: Saudi host](runbooks/go-live.md#later-saudi-host).

---

## 1. Objectives (targets)

| Objective                      | Target   | How                                    |
| :----------------------------- | :------- | :------------------------------------- |
| Recovery Point Objective (RPO) | < 1 hour | Supabase point-in-time recovery (PITR) |
| Recovery Time Objective (RTO)  | < 30 min | Timed restore drill (G5)               |

---

## 2. Backups by plan

Checked 2026-12-24 in [Supabase's backup docs](https://supabase.com/docs/guides/platform/backups).

| Plan              | Database backups by Supabase                          | Use for Baynun             |
| :---------------- | :---------------------------------------------------- | :------------------------- |
| Free              | **None.** The project can pause after low activity    | **Testing only**           |
| Pro               | Daily, kept 7 days                                    | Not enough for RPO < 1 h   |
| Pro + PITR add-on | Any point in time, about 2 min of loss; no more daily | **Required before launch** |
| Team / Enterprise | Daily, kept 14 / up to 30 days; PITR add-on           | Not planned                |

No plan's database backup holds storage **files** or custom role passwords. Cost: [supabase-vercel.md](runbooks/supabase-vercel.md#7-free-plan-limits).

### What holds data

| Store                    | Holds                                                                                                     | Evidence                                                                                                            |
| :----------------------- | :-------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------ |
| PostgreSQL + pgvector    | Users, workspaces, billing, agents, conversations, audit events, **and knowledge chunks with embeddings** | `packages/db/src/schema/knowledge.ts`                                                                               |
| S3-compatible storage    | Uploaded source documents, chat attachments, audit exports                                                | `packages/storage/`, `packages/api/src/modules/knowledge/router.ts`, `packages/api/src/modules/chat/attachments.ts` |
| `SECRETS_ENCRYPTION_KEY` | Key for encrypted tool secrets and WhatsApp tokens; restored data is unreadable without it                | `packages/api/src/modules/tools/secrets-vault.ts`                                                                   |

There is no separate vector database: backing up Postgres backs up the vectors.

---

## 3. Backup procedures

Never put a password or key on the command line or in the repo. The copies hold customer data: keep them encrypted and private.

### 3.1 Database

PITR is automatic once the add-on is on. Also take your own dump (required on the free plan, and a copy outside Supabase on any plan). Use the **session pooler** (port `5432`) and Postgres client tools at least as new as the server.

```bash
read -rs PGPASSWORD && export PGPASSWORD   # type the database password
SOURCE_URL="postgresql://postgres.<ref>@aws-0-eu-west-1.pooler.supabase.com:5432/postgres"
DUMP="baynun_$(date +%Y%m%d_%H%M%S).dump"
pg_dump --format=custom --no-owner --no-privileges --schema=public --schema=drizzle \
  --file="$DUMP" "$SOURCE_URL"
```

`public` holds the app's tables, `drizzle` the migration history. Supabase's own schemas are left out. Save the row counts that `restore:check` prints, to compare after a restore.

### 3.2 Files (storage bucket)

Supabase's S3 API has [no versioning](https://supabase.com/docs/guides/storage/s3/compatibility), so copy the bucket on a schedule. Create S3 access keys under the project's Storage settings ([docs](https://supabase.com/docs/guides/storage/s3/authentication)) and store them with `aws configure --profile baynun`.

```bash
aws s3 sync "s3://<bucket>" "<private folder>/<bucket>" --profile baynun \
  --endpoint-url https://<ref>.storage.supabase.co/storage/v1/s3 --region eu-west-1
```

- Without `--delete`, a file deleted in Baynun stays in the copy. Set how long copies are kept (**Owner**, with the retention decision #1068).
- How often and where the copy runs: **Owner** to decide. Copy right after each database dump.
- If the storage host changes (D9), use that host's S3 endpoint.

### 3.3 Encryption key

Keep a copy of `SECRETS_ENCRYPTION_KEY` outside Vercel and the worker host ([G7](runbooks/go-live.md#g7-secrets_encryption_key-escrowed)).

---

## 4. Restoration

Restore into a **new** Supabase project, never over production. First: turn off its [Data API](runbooks/supabase-vercel.md#0-turn-off-the-data-api-first).

**A. From Supabase (paid, preferred):** Database → Backups → **Restore to a New Project**, pick the time ([docs](https://supabase.com/docs/guides/platform/clone-project)). It copies the database, not storage files, API keys or project settings.

**B. From a dump** (free plan, or Supabase unavailable), into an empty project:

```bash
read -rs PGPASSWORD && export PGPASSWORD   # the new project's password
TARGET_URL="postgresql://postgres.<new-ref>@aws-0-eu-west-1.pooler.supabase.com:5432/postgres"
psql "$TARGET_URL" -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS vector;"
# the project already has a "public" schema: leave it out of the restore list
pg_restore -l "$DUMP" | grep -vE " (SCHEMA - public|COMMENT - SCHEMA public) " > restore.list
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  -L restore.list --dbname="$TARGET_URL" "$DUMP"
```

- Do not run migrations on the target first, and never use `--data-only` into an existing schema: invoice triggers reject it.
- The `vector` extension must be in the same schema as on the source.
- Path B passed `restore:check` on a local Postgres 18 copy (2026-12-24). On 2026-12-29 a dump of the Supabase test project was restored into a local Postgres 17 and passed with the same counts. It has **not** been restored **into** Supabase.

**Then, for both:**

1. Set the [role timeouts](runbooks/supabase-vercel.md#2-set-the-timeouts-on-the-database-role).
2. Put the files into a new private bucket:
   ```bash
   aws s3 sync "<private folder>/<bucket>" "s3://<new-bucket>" --profile baynun-restore \
     --endpoint-url https://<new-ref>.storage.supabase.co/storage/v1/s3 --region eu-west-1
   ```
   One file only: `aws s3 cp` with the same two paths ending in the object key. If the upload fails on a checksum, set `AWS_REQUEST_CHECKSUM_CALCULATION=when_required` (not tested against Supabase).
3. **Re-embedding fallback:** embeddings can be rebuilt per agent from stored chunk text with `POST …/migrate-embeddings` (`packages/api/src/modules/knowledge/router.ts`). A one-shot script for all workspaces is not built (#199).

## 5. Check the restored copy

Set `DATABASE_URL` (the copy, session pooler) and `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (the copy's bucket) in the shell without echoing them, then:

```bash
pnpm -F @workspace/db restore:check
```

It only reads, never prints the connection string, and exits 0 only when migrations, pgvector, every trigger, every index and every referenced file pass.

It **cannot judge lost rows or constraints** (keys and rules between tables). Compare the counts it prints with those saved from the source. Constraints must be the same. Rows may differ only by what was written between the count and the backup's moment; after a restore to a point in time there are no saved counts, so compare with the original if it can still be read.

To open a conversation and a file, start the app against the copy with the escrowed key, under these rules:

- reachable only by the person drilling; no public address;
- no live Stripe, email, WhatsApp or other integration keys; no worker;
- only the copy's database and bucket credentials, never production's;
- outbound traffic blocked except to them: stored tool secrets become usable.

Then, as a workspace owner, call `GET /api/organizations/<workspaceId>/audit/verify`: a valid chain proves the key matches. Delete the copy project and files after the drill.

## 6. After the backup's moment

Only when the copy becomes the live database. It knows nothing that happened after the backup: people erased since then are back, and messages sent since then can look unsent. Not rehearsed yet (#1041). Keep the worker **stopped** until both steps are done.

1. **Erase again.** In the original database, if it can still be read, list what was erased after the backup:

   ```sql
   select created_at, workspace_id, action, resource_id from audit_event
   where action in ('contact.erased', 'workspace.erased', 'contact.memory_delete', 'integration.shopify_data_erased') and created_at > '<backup time, UTC>'
   order by created_at;
   ```

   A platform admin's delete also moves that workspace's audit rows to a file in the bucket (folder in `packages/api/src/modules/audit/retention.ts`), so look there too. Accounts that people deleted themselves are not in this list. Erase each one again in the app. If the original cannot be read, use the support inbox's erase requests and write the gap in the incident note.

2. **Review waiting messages.** In the copy, look at what the worker would send:

   ```sql
   select c.workspace_id, count(*), min(m.created_at) from message m
   join conversation c on c.id = m.conversation_id where m.delivery_status = 'pending' group by 1;
   select status, count(*) from outbox_event group by 1;
   select workspace_id, status, count(*) from mission group by 1, 2;
   select workspace_id, status, count(*) from whatsapp_campaign group by 1, 2;
   select workspace_id, status, count(*) from voice_campaign group by 1, 2;
   select workspace_id, status, count(*) from abandoned_cart group by 1, 2;
   select workspace_id, status, count(*) from automation_event group by 1, 2;
   ```

   Some of these may already have reached the customer. The incident lead decides with the workspace owner what is stopped before the worker starts.

Then start the worker and check that its container is healthy and `/api/worker-health` answers 200.
