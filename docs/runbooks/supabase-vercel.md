# Supabase + Vercel hosting (#135)

For now: **Supabase free** (project `baynun`, Ireland `eu-west-1`) + **Vercel Hobby**. Supabase free is for testing only; [upgrade it before launch](#7-free-plan-limits). Not KSA-hosted; a Saudi-hosted option comes later for clients that need data residency.

The organisation region `ksa` is only a name for "the database in `DATABASE_URL`". Regions map by variable, never by host name (`packages/db/src/region.ts`), so this Ireland database is not detected or reported as KSA hosting anywhere in code.

## 0. Turn off the Data API first

Required in **every** Supabase project Baynun uses (production, test, restore drill), before any data is loaded (#1100). The app connects to Postgres directly and never uses this API.

Supabase dashboard → project → **Integrations → Data API → Overview** → turn **Enable Data API** off ([Supabase's guide](https://supabase.com/docs/guides/api/securing-your-api#disable-the-data-api)). Prove it with the [public-key test](go-live.md#data-api-off) (go-live G28).

## 1. Copy the connection strings

Supabase dashboard → project `baynun` → **Connect**:

| Use                                             | Supabase string                       | Port   | Env var                 |
| ----------------------------------------------- | ------------------------------------- | ------ | ----------------------- |
| Web app (Vercel)                                | Transaction pooler (Supavisor)        | `6543` | `DATABASE_URL`          |
| Migrations, the worker, and web session clients | Session pooler (or Direct, IPv6 only) | `5432` | `DATABASE_URL_UNPOOLED` |

Shapes (placeholders, never commit real values):

```
DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-eu-west-1.pooler.supabase.com:6543/postgres"
DATABASE_URL_UNPOOLED="postgresql://postgres.<ref>:<password>@aws-0-eu-west-1.pooler.supabase.com:5432/postgres"
```

- The Direct string (`db.<ref>.supabase.co`) is IPv6 only on the free plan; use the Session pooler from IPv4 hosts (GitHub Actions, most worker hosts).
- `DATABASE_URL_UNPOOLED` falls back to `DATABASE_URL` when unset (local dev needs only `DATABASE_URL`).
- On port `6543` (or `?pgbouncer=true`) the app turns off prepared statements and sends no startup settings (`packages/db/src/url.ts`). Step 2 sets those settings on the role instead.

## 2. Set the timeouts on the database role

The app normally sends `lock_timeout` and `idle_in_transaction_session_timeout` when it connects. The transaction pooler does not keep them, so set them once in the Supabase **SQL Editor** (same values as `packages/db/src/server.ts`):

```sql
ALTER ROLE postgres SET lock_timeout = '10s';
ALTER ROLE postgres SET idle_in_transaction_session_timeout = '60s';
```

Use the role from your connection string (`postgres`, shown as `postgres.<ref>` in the pooler URL). Check from a new connection: `SHOW lock_timeout; SHOW idle_in_transaction_session_timeout;`.

## 3. pgvector

Migration `0016` runs `CREATE EXTENSION IF NOT EXISTS vector`, so `db:migrate` enables it. Supabase ships pgvector 0.8+; the worker checks the version at start (`packages/db/src/pgvector.ts`). To check by hand: `SELECT extversion FROM pg_extension WHERE extname = 'vector';`.

## 4. Vercel (web)

1. Import the repo; root directory `apps/web`.
2. **Settings → Functions → Function Region**: `Dublin, Ireland (dub1)`, next to the database.
3. **Settings → Environment Variables** (tick **Production** only, never Preview: see [section 8](#8-release-and-roll-back)): `DATABASE_URL` (transaction pooler, port `6543`), `DATABASE_URL_UNPOOLED` (session pooler, port `5432`), plus every other variable listed by the production config check (`docs/OPERATIONS.md`). The web app needs both: inbox presence (`LISTEN`) needs a session connection and uses `SESSION_DATABASE_URL` in `packages/db/src/server.ts`. The session pooler takes **15 connections in all** on the free plan (measured 2026-12-28; more fail with `EMAXCONNSESSION`): 11 for a running worker (its rate limiter included), 1 for each web instance that has opened an inbox. More than 4 such instances, or two workers at once, do not fit: raise **Pool Size** in the database settings first (Postgres itself allows 60 connections). Everything else in the web app, including the rate limiter and hosted chat lookups, uses the transaction pooler (#1045).
4. **File storage:** the bucket is private, and `S3_PUBLIC_READ=false` is set here and for the worker (the default is `true`). Check: open a customer file by its plain address, without signing in; it must be refused (#1037).
5. **Build memory:** `GOMEMLIMIT=5GiB` for Production. The type check needs about 4.5 GB, and without this limit a build from an empty cache can run out of memory on the 8 GB build machine (2026-12-29, #1247). Four builds from an empty cache passed with it. 3 GB is too low: the check slows to a crawl.

## 5. Run migrations

From a trusted machine (never commit the URL):

```sh
DATABASE_URL="<session pooler URL>" DATABASE_URL_UNPOOLED="<session pooler URL>" \
  pnpm -F @workspace/db db:migrate
```

`drizzle.config.ts` uses `DATABASE_URL_UNPOOLED`, falling back to `DATABASE_URL`. Run it before each deploy that adds a migration (see `deploy.md`).

## 6. Where the worker runs

The worker (`apps/worker`) is a long-running poller (`SKIP LOCKED`); Vercel functions cannot host it.

**Chosen 2026-12-26:** AWS Lightsail in Ireland (`eu-west-1`), Linux, 1 GB, on new-customer credits ([limits](#7-free-plan-limits)). Not set up or tested yet. One server for production and one for the test environment, each running the same Dockerfile. Other options:

| Option                                                 | Cost        | Notes                                                                        |
| ------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------- |
| Small VM / VPS near the database                       | ~$4–6/month | Run `apps/worker/Dockerfile` with `--stop-timeout 45`. Most control.         |
| Fly.io / Railway / Render, region nearest the database | Low / free  | Deploy the same Dockerfile; check the plan does not sleep the process.       |
| Not running yet                                        | $0          | Web works; background jobs (ingestion, outboxes, SLA, campaigns) do not run. |

Worker env: `DATABASE_URL_UNPOOLED` = session pooler URL (port `5432`), plus `DATABASE_URL` and the rest of the production config. The worker prefers `DATABASE_URL_UNPOOLED` (`apps/worker/src/database-url.ts`).

### Test environment

- **Address:** `https://baynun-git-release-candidate-xb3soxs-projects.vercel.app`, behind Vercel's login. It is a preview of `release-candidate`, updated by hand.
- **Access:** people sign in to Vercel. Automated checks send the project's bypass secret (Vercel → Settings → Deployment Protection) as the `x-vercel-protection-bypass` header, to this address only. Never commit or print it.
- **Holds:** its own Supabase project and private bucket in Ireland, test keys only, offline AI, invite-only sign-up. No customer data.
- **Worker:** started by hand on the owner's PC until a server exists ([#1037](https://github.com/xb3sox/baynun/issues/1037)).
- **Load tests and security scans:** only after [Vercel's written answer](go-live.md#load-test).

## 7. Free plan limits

- **Free projects pause after 7 days with no activity.** A paused project refuses connections until restored from the dashboard. A running worker keeps it active; otherwise restore it by hand or upgrade before launch.
- 500 MB database, limited pooler connections: keep Vercel and worker pool sizes small.
- No automatic backups or point-in-time recovery (PITR) on free; take your own `pg_dump` backups.

- At most 2 active free projects per account: one for production, one for tests. The test project pauses when nobody uses it.
- Storage: 1 GB of files. Supabase does not support setting browser rules (CORS) through S3, so prove a real browser upload before relying on it ([#1037](https://github.com/xb3sox/baynun/issues/1037)).

**AWS free plan** (worker), checked 2026-12-26 ([plans](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html), [FAQ](https://aws.amazon.com/free/free-tier-faqs/), [Lightsail prices](https://aws.amazon.com/lightsail/pricing/)):

- Only for someone who has never had an AWS account. $100 in credits at sign-up. Two 1 GB servers at $7 use about $84 in 6 months. The approved $157 a month counts only one of them; after the credits the test server is $7 more, not approved yet.
- **It ends 6 months after sign-up, or when the credits run out.** The account then closes and the servers stop. Upgrading to the paid plan before that day keeps them, but it starts billing once the credits are gone: ask the owner first. Write the day in [#1037](https://github.com/xb3sox/baynun/issues/1037) when the account is opened.
- Not eligible? Ask the owner before paying $7 a month for each server.

**Email:** Resend's free plan sends 100 emails a day and 3,000 a month (checked 2026-12-26). Enough for a few invited stores; watch the daily limit.

**Paid database plan** ([#135](https://github.com/xb3sox/baynun/issues/135#issuecomment-7958494434)): upgrade to Pro and turn on the PITR add-on. The owner approved the cost on 2026-12-26 but wants no spending until there are clients. Recommended start, not decided: before the first real customer data. Until then the only copy is your own `pg_dump`.

- Cost, checked 2026-12-22: about $130 a month ([Supabase's example](https://supabase.com/docs/guides/platform/manage-your-usage/point-in-time-recovery#one-project): Pro $25, Small compute $15, 7-day PITR $100, less a $10 credit). The Spend Cap does not cover PITR. Check the price again before buying.
- PITR loses at most about 2 minutes of data, which meets the 1-hour RPO. It replaces the daily backups.
- Paid projects never pause.
- Prove it with a timed restore: go-live gate [G5](go-live.md#g5-postgres-backup--timed-restore-drill).

## 8. Release and roll back

A merge to `main` never goes live: `apps/web/vercel.json` switches off Vercel's own deploys of every branch. (Skipped branch builds also count towards the free plan's 100 deployments a day, which a release needs too.) The only supported way to put a commit live is the **CD / Release (Vercel)** workflow (`.github/workflows/release-vercel.yml`).

**Set up once, before any production secret is added to Vercel (owner):**

1. GitHub → Settings → Environments → `Production`: the owner is a required reviewer, and deployment branches are exactly `main`. The workflow refuses to run otherwise.
2. In that environment, add the secrets `VERCEL_TOKEN` (scope **Full Account**, with an expiry date: the CLI asks Vercel who the user is, and a key limited to a team or project gets "User not found"; check a new one with `vercel whoami --token`) and `PRODUCTION_DATABASE_URL_UNPOOLED` (session pooler, port `5432`).
3. Add the repository variables `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` and, last, `PRODUCTION_VERCEL_URL` (for example `https://baynun.com`). Until that last one exists the workflow does nothing.
4. In Vercel → Settings → Environments → Production → Branch Tracking, turn **Auto-assign Custom Production Domains** off. Without this, `vercel --prod` or a redeploy from the dashboard goes live at once. Check it again after a rollback: undoing one can switch it back on.
5. In Vercel, tick only **Production** for every production value. Preview and Development must never hold one: a preview runs the code of any pushed branch. Check with `npx vercel env ls preview`: it lists no production value.

`PRODUCTION_VERCEL_URL` must be the custom domain, never a `*.vercel.app` address: those can show a build before it is promoted. The first run also creates a project secret (`VERCEL_AUTOMATION_BYPASS_SECRET`), so CI can open the new build behind Vercel's login.

**First release: bring the code to `main` (owner).** The launch work is on `release-candidate`, and only a commit on `main` can be released.

1. Finish the launch items in the repository's private security advisories. Their fixes go into `release-candidate` last, right before this release, never earlier: the repository is public.
2. Run **CI / Tests** by hand on `release-candidate` (Actions → Run workflow; a push there starts nothing) and wait until Checks and Advisories are green. Then run **CI / E2E / Web** the same way.
3. Open a pull request from `release-candidate` to `main` and squash-merge it when it is green. This does not go live.
4. Release that new commit on `main`, as below.

**Before a release:**

1. Have the worker image of the same commit ready ([section 6](#6-where-the-worker-runs)), and keep the one that runs now.
2. Take a database dump and note its time ([how](../BACKUP_AND_RESTORE.md#3-backup-procedures)).
3. Pick a quiet time and check that no transaction is long open. Migrations wait for it, and chat waits for them (up to the role's `lock_timeout`, [section 2](#2-set-the-timeouts-on-the-database-role)):

   ```sql
   select pid, state, now() - xact_start as open_for
   from pg_stat_activity where xact_start is not null order by open_for desc;
   ```

**Release:** Actions → CD / Release (Vercel) → Run workflow from `main` with the full commit SHA → approve. It then:

1. checks that the commit is on `main` and that Checks and Advisories passed on it (before the approval);
2. builds on Vercel without moving the domain;
3. applies the migrations, and stops if one is still pending;
4. asks the new build for `/api/health` and `/api/ready`;
5. moves the domain, confirms that the new build is live, then checks the live site.

A failure before step 5 leaves customers on the release they had. From step 3 on, the database already has the new schema. If "Apply migrations" itself fails, nothing was applied, but the run does not say why: look in the Postgres logs (Supabase → Logs). For `canceling statement due to lock timeout`, find the open transaction (query above) and run the release again.

**Right after it is live, update the worker.** The workflow does not do it, and the run's summary reminds you:

1. Stop the old worker with `docker stop --time 45 <container>`, so it finishes what it is doing. Then start the new image.
2. After a minute, `docker ps` must show the new container as healthy.
3. **At least 6 minutes after stopping the old worker**, `<address>/api/worker-health` must answer 200. Earlier, 200 proves nothing: the old worker's last sign of life counts for 5 minutes.
4. Sign in, send one chat message, upload one file and send one email reply.

**Roll back:** `npx vercel rollback <address>`, signed in to the project, then put the worker image of that release back ([full plan](go-live.md#rollback-plan)). The run's summary page prints this command with the address of the release before it. Roll back first; do not re-run a release that failed after it went live, because on the Hobby plan only one step back is possible. Migrations stay applied, so each migration must also work with the release before it.
