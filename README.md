# Baynun

Purpose: overview and getting started: install, local services, seed logins. Last reviewed: 2026-12-24.

Baynun (بَيْنُون) is an AI customer agent for a business's website, in Arabic first and English. It answers from the information the business adds. It can save a mobile number, take an appointment request and follow steps the business wrote, such as for a return. The dashboard shows the team what needs a person.

It is for owners of Saudi businesses with 1 to 20 people whose customers use their website. Launch is by invitation. Message and look: [docs/BRAND.md](./docs/BRAND.md).

## Core capabilities

- **Agents:** configure, test in a playground, and publish versioned releases.
- **Knowledge:** files, URLs, text and Q&A pairs, with hybrid search, cited sources and refusal when nothing relevant is found.
- **Channels:** embeddable website widget, hosted chat page, email and Telegram. WhatsApp is in the code but not launched.
- **Inbox:** live conversations, a teammate can take over, and an optional Chatwoot connection.
- **Actions:** HTTP and MCP tools the agent can call, with approval for actions that change data.
- **Operations:** contacts, leads, appointment requests, analytics and agent evaluations.
- **Workspaces:** Arabic and English UI, member, admin and owner roles, two-factor sign-in and an audit log.
- **Developer access:** scoped workspace API keys, a REST endpoint for sending messages to an agent, and an MCP server.

Online payment is not open yet.

The repository is a monorepo: Next.js web app (`apps/web`), background worker (`apps/worker`) and shared packages (`packages/*`).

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

The commands are identical in Git Bash, PowerShell, macOS and Linux, apart from the copy step above. Docker Compose reads the root `.env`, so one file configures both the containers and the app.

Billing uses Stripe, and paid checkout is off. Never put live keys in a local file.

### Sign in

Seeded logins use the password `Pa$$w0rd` (from `SEED_EMAIL`/`SEED_PASSWORD`, default `me@baynun.test`):

- `me+org-owner@baynun.test` owns a workspace.
- `me+user@baynun.test` has none.

Optional, dev only: `pnpm with-env pnpm -F @workspace/db db:seed:demo` fills the seeded workspace with an Arabic demo business (agents, conversations, leads, appointments, analytics data) for screenshots and videos, and adds `me+org-owner@baynun.test` to it (workspace "Baynun Demo Workspace", `/ar/dashboard/baynun-demo`). Run it after `pnpm services:setup`. It refuses to run in production.

### Services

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

Local credentials are throwaway dev values (database and user `baynun`, password `baynun_local_dev`; S3 bucket `baynun-local`). The Mailpit inbox is at http://localhost:18025.

### Troubleshooting

- **Port already allocated:** set another one in `.env`, re-run `pnpm services:start`, and update the matching URL.
- **Env not loaded in a script:** prefix it with `pnpm with-env`.
- **`Can't resolve '../../.content-collections/generated'`:** when running the web app without Turbo (`pnpm with-env pnpm -F web dev`), build the CMS content once first with `pnpm -F @workspace/cms build`.
- **Bucket or CORS policy missing:** `docker compose run --rm s3-init`.
- **Older checkout:** see [Coming from an older checkout](./CONTRIBUTING.md#coming-from-an-older-checkout).

## Development

| Task                     | Command                                           |
| ------------------------ | ------------------------------------------------- |
| Run all apps             | `pnpm dev`                                        |
| Build                    | `pnpm build`                                      |
| Lint                     | `pnpm lint` (fix: `pnpm lint:fix`)                |
| Format check             | `pnpm format` (fix: `pnpm format:fix`)            |
| Type check               | `pnpm with-env pnpm typecheck`                    |
| Unit and integration     | `pnpm with-env pnpm test` (services running)      |
| End-to-end               | `pnpm test:e2e`                                   |
| Dependency advisory gate | `pnpm audit:deps`                                 |
| Generate a migration     | `pnpm with-env pnpm -F @workspace/db db:generate` |
| Apply migrations         | `pnpm with-env pnpm -F @workspace/db db:migrate`  |
| Browse the database      | `pnpm with-env pnpm -F @workspace/db db:studio`   |

## Documentation and support

- [Documentation index](./docs/README.md)
- [Contributing](./CONTRIBUTING.md) and the [agent guide](./AGENTS.md) (workflow, commands, conventions)
- Bugs and tasks: GitHub Issues, using the Bug or Task template
- Security vulnerabilities: report privately as described in [SECURITY.md](./SECURITY.md), not in a public issue
- [License](./LICENSE.md)
