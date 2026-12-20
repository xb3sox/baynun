# Baynun

Purpose: getting started: install, local services, seed logins. Last reviewed: 2026-12-15.

Arabic-first customer AI operations platform (monorepo: Next.js web app, API, DB, worker).

All docs, with purpose, owner and status: [docs/README.md](./docs/README.md). Product and architecture docs: [PRD.md](./PRD.md), [ARCHITECTURE.md](./ARCHITECTURE.md), [CONTRIBUTING.md](./CONTRIBUTING.md), [TESTING.md](./TESTING.md). Agent guide: [AGENTS.md](./AGENTS.md).

## Getting started

Prerequisites: Node 24 (`.nvmrc`), pnpm 12 (`corepack enable`), Docker (Docker Desktop on Windows/macOS).

```bash
pnpm install

# 1. Env files are copied from the committed templates (the real files are gitignored).
cp .env.example .env
cp apps/web/.env.example apps/web/.env.local
#    PowerShell: Copy-Item .env.example .env; Copy-Item apps/web/.env.example apps/web/.env.local

# 2. Start Postgres (pgvector), S3 storage and Mailpit, create the S3 bucket, migrate and seed the DB.
pnpm services:setup

# 3. Run the app (http://localhost:3000). Turbo builds the CMS content (@workspace/cms) first.
pnpm dev
```

Sign in with a seeded login (password `Pa$$w0rd`, from `SEED_EMAIL`/`SEED_PASSWORD`, default `me@baynun.test`): `me+org-owner@baynun.test` owns a workspace, `me+user@baynun.test` has none.

Optional, dev only: `pnpm with-env pnpm -F @workspace/db db:seed:demo` fills the seeded workspace with an Arabic demo business (agents, conversations, leads, appointments, analytics data) for screenshots and videos, and adds `me+org-owner@baynun.test` to it (workspace "Baynun Demo Workspace", `/ar/dashboard/baynun-demo`). Run it after `pnpm services:setup`. It is idempotent and refuses to run in production.

The seeded workspace was renamed from `wasil-demo` (IDs `seed_*_wasil`) to `baynun-demo` (`seed_*_baynun`). A database seeded before the rename must be reset (the seed stops with a message saying so): `docker compose down -v` (deletes the local data volumes; not while others share the DB container), then `pnpm services:setup` and the demo seed above.

Running the web app without Turbo (`pnpm with-env pnpm -F web dev`): build the CMS content once first with `pnpm -F @workspace/cms build`, or pages fail with `Can't resolve '../../.content-collections/generated'`.

The commands are identical in Git Bash, PowerShell, macOS and Linux. Docker Compose reads the root `.env`, so one file configures both the containers and the app.

Launch billing is **Stripe**, sold by **Brngt LLC** (US) (#839; the code switch is #846, not merged yet). Moyasar, mada and ZATCA move to after launch (#72, #73). Until #846 merges the build selects Moyasar. The `.env.example` default `BILLING_PROVIDER="sandbox"` runs the in-app billing sandbox instead, so local dev needs no Moyasar keys. To test against Moyasar, remove that line and fill `MOYASAR_SECRET_KEY` (the `sk_test_...` key of a Moyasar test account) and `MOYASAR_WEBHOOK_SECRET` (any value of 16+ characters) in the root `.env`. Never put live keys in a local file. Deployments refuse the sandbox.

### What `pnpm services:*` does

| Script                 | Effect                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `pnpm services:start`  | Starts `db`, `mailpit`, `s3` and waits until each is healthy, then runs the one-shot `s3-init` (bucket + CORS, idempotent). |
| `pnpm services:setup`  | `services:start`, then DB migrations and seed.                                                                              |
| `pnpm services:status` | `docker compose ps`.                                                                                                        |
| `pnpm services:logs`   | Follows container logs.                                                                                                     |
| `pnpm services:stop`   | `docker compose down`: containers are removed, the data volumes `baynun_postgres_data` and `baynun_s3_data` are kept.       |

### Ports

Defaults avoid the common 5432 / 1025 / 8025 / 9000 so they do not collide with other local services. Change any of them in the root `.env` (and keep the matching URL variable in step). `apps/web/.env.local` repeats the `NODEMAILER_*` and `S3_*` values, so change them there too if you run `pnpm --filter web test:e2e` or the web app directly.

| Service                 | Host port default | Variable            | Keep in step with             |
| ----------------------- | ----------------- | ------------------- | ----------------------------- |
| Postgres                | `54329`           | `POSTGRES_PORT`     | port in `DATABASE_URL`        |
| S3 API (RustFS)         | `19000`           | `S3_PORT`           | port in `S3_ENDPOINT`         |
| S3 web console          | `19001`           | `S3_CONSOLE_PORT`   | -                             |
| Mailpit SMTP            | `11025`           | `MAILPIT_SMTP_PORT` | `NODEMAILER_PORT`             |
| Mailpit inbox (web/API) | `18025`           | `MAILPIT_WEB_PORT`  | `MAILPIT_URL` for e2e, if set |

Local credentials are throwaway dev values from the templates (database and user `wasil`, kept from the old name so existing `.env` files still work; S3 bucket `baynun-local`). The Mailpit inbox is at http://localhost:18025.

### Coming from the old `wasil` stack

The compose project and bucket were renamed from `wasil` / `wasil-local` to `baynun` / `baynun-local` (#945). The old `wasil` containers hold the same host ports, so stop them first (`docker compose -p wasil stop`), then run `pnpm services:setup`: the `baynun` project starts on new, empty volumes and seeds again. Set `S3_BUCKET=baynun-local` in your `.env` (or keep `wasil-local`: `s3-init` creates whichever bucket `S3_BUCKET` names). The database user, password and name stay `wasil`, so `DATABASE_URL` does not change. The old `wasil_postgres_data` and `wasil_s3_data` volumes are left as they were; delete them with `docker volume rm` once you no longer need them.

### Coming from the old `turbostarter` stack

The compose project is now `baynun`, so containers and volumes are named `baynun-*` / `baynun_*`. Volumes of an older checkout (`turbostarter_postgres_data`, `turbostarter_s3_data`) are not reused: the new stack starts empty. Dev data is disposable (`pnpm services:setup` migrates and seeds again); to keep a database, dump it from the old container before stopping it and restore it into the new one.

### Troubleshooting

- A port is already allocated: set another one in `.env`, re-run `pnpm services:start`, and update the matching URL.
- Env not loaded in a script: prefix it with `pnpm with-env`.
- Re-create the bucket or re-apply its CORS policy: `docker compose run --rm s3-init`.

## Updating from TurboStarter

Baynun is built on [TurboStarter Core](https://github.com/turbostarter/core) and shares its git history. That repo is private: you need a TurboStarter licence with GitHub access to it. Bring upstream changes in with `git merge`, never `git rebase`. A merge keeps the shared history, so the next update only brings the new upstream commits. A rebase rewrites Baynun's history, and every later update conflicts again.

```bash
# Once per clone
git remote add upstream https://github.com/turbostarter/core.git
git remote set-url --push upstream no-push   # never push to upstream

# Each update
git fetch origin && git fetch upstream
git switch -c chore/upstream-<version> origin/main
git merge upstream/main                      # resolve conflicts, then commit
pnpm install
pnpm format && pnpm lint && pnpm typecheck && pnpm test && pnpm audit:deps
git merge-base --is-ancestor upstream/main HEAD && echo "upstream merged"
git push -u origin chore/upstream-<version>
```

- Conflicts: keep Baynun's version of anything rebranded or rebuilt (brand strings, i18n, marketing, auth, billing, API modules) and take upstream's fixes and dependency bumps. Do not re-add what Baynun removed (mobile app, `es` locale).
- Some upstream fixes were ported by hand before a merge, for example `idle_timeout` in `packages/db/src/server.ts` (`DB_IDLE_TIMEOUT_S`). Keep Baynun's version when they conflict.
- Open the PR into `main` with the `human` label, and never auto-merge it. It must land as a merge commit: a squash merge drops upstream from the history, and the next update starts from the old base again.

### Landing the upstream PR

`main` normally blocks merge commits: the repo allows only squash merges, and `main`'s branch protection has "Require linear history" on, applies it to admins, and requires a PR. Pushing the merge commit straight to `main` is blocked too, so the owner lands it through the PR:

1. Settings → General → Pull Requests: turn on "Allow merge commits".
2. Settings → Branches → the `main` rule (or the ruleset, if `main` moves to one): turn off "Require linear history".
3. Merge the PR with "Create a merge commit". Not "Squash and merge".
4. Turn "Require linear history" back on and "Allow merge commits" back off.
5. Check that upstream is now in `main`'s history. Run it in the clone you merged from, and do not fetch `upstream` first, so `upstream/main` is still the commit you merged. If this fails, the PR was squashed: the next update starts from the old base again.

```bash
git fetch origin
git merge-base --is-ancestor upstream/main origin/main && echo "upstream is in main"
```
