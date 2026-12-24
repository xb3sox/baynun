# AGENTS.md

Purpose: rules and workflow for AI agents in this repo. Last reviewed: 2026-12-22.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root — prefer `apps/web/node_modules/next/dist/docs/` or the workspace hoist) before writing any Next.js code. Heed deprecation notices.

This block is written for Next.js 16.4. Verify patterns against bundled docs when upgrading.

<!-- END:nextjs-agent-rules -->

Guide for AI agents working on the Baynun monorepo.

## Communication style

- Always talk ultra-short, clear, concise, and simple.
- Use emojis to make updates easy to scan.
- Bullet points over paragraphs; zero filler.

## Agent rules

**DO:**

- Read existing files before editing; understand imports and structure first
- Keep diffs minimal and scoped to the request
- Use `pnpm --filter <pkg>` for package-specific commands
- Use `pnpm with-env` for commands needing environment variables
- Add dependencies via `pnpm add -F <pkg>` in the appropriate package
- Follow existing code style, naming, and file layout
- Use explicit types; prefer `interface` over `type` for objects
- Use Zod for validation
- Check `packages/*` for shared helpers before duplicating logic
- Import from package entry points (`@workspace/ui-web`, not deep paths)

**DON'T:**

- Commit, push, or modify git state unless explicitly asked (working an `agent` issue below counts as asked)
- Run destructive commands (`reset --hard`, force-push) without permission
- Invent ad-hoc scripts; use repo commands from the table below
- Reformat unrelated code or make drive-by changes
- Delete or rewrite unrelated code
- Use `any` or unsafe type casts
- Use enums (prefer maps/objects)
- Use classes (prefer functions)

## Agent workflow

GitHub is the source of truth: issues hold the goal, **Done when** (measurable) and dependencies (blocked-by); this repo's Project board (`gh repo view --json projectsV2`) holds priority and status. The owner picks: board order plus the `agent` label means ready.

1. **Start clean**: remove your worktrees whose PR is merged or closed (clean ones only); `gh pr update-branch` your open auto-merge PRs that are behind. If the base branch's CI is red, fix that first.
2. **Pick**: the issue number you were given, else the topmost issue in the board's Todo column that `gh issue list -l agent --search "no:assignee -is:blocked -label:blocked -label:human"` returns (no board access: the oldest of those). Skip any with a linked open PR (or failing another check) and take the next; check at most 20. No **Done when** list (or Acceptance / Definition of done) → comment what is missing, label `blocked`, pick the next. None → stop.
3. **Claim**: `gh issue edit <n> --add-assignee @me`; board Status → `In Progress`.
4. **Build**: `git worktree add` from `origin/release-candidate` until launch ([docs/LAUNCH.md](docs/LAUNCH.md)), then `origin/main`, branch `<type>/<n>-<slug>`. CodeGraph before reading files. Failing test first, then the smallest change that meets every Done-when item. Subagents only for wide search or independent review.
5. **Verify**: `pnpm format && pnpm lint && pnpm typecheck && pnpm test && pnpm audit:deps` (an advisory your change did not add: note it in the PR, fix it in its own issue). UI: browser screenshot, clean console, axe. Sensitive paths: `security-and-hardening` review. Touched pages: Lighthouse. Architecture: core `code-reviewer` + lint.
6. **Review**: the other vendor reviews (`codex review --base origin/<base branch>` if Claude built it; core `code-reviewer` if Codex did), asked for real bugs only, not style. Fix confirmed findings.
7. **PR**: until launch `--base release-candidate`; GitHub closes issues only from `main`, so close the issue by hand after the merge. `Closes #<n>`, gate output, screenshots, Done-when checklist; board → `In Review`. Then `gh pr merge --auto --squash`; GitHub merges when required checks pass.
8. **Sensitive** (auth, db/migrations, billing, tenancy, data deletion, CI/workflows, dependencies, deploy): label the PR `human`, no auto-merge; the owner merges. Exception: a security patch (a pnpm override or upgrade bounded to the vulnerable major, e.g. `"ws@>=8 <8.23.0": ^8.23.1`, with only the matching lockfile change) may auto-merge once `pnpm audit:deps`, every required check and the review are green. Production releases need the owner's approval on the `Production` environment.
9. **Feedback**: fix CI failures and review comments on the same branch. Before each retry, comment what failed and what you will change. Max **2 retries** per problem, then label the issue `blocked` (or `human` for owner-only work), comment what is needed, unassign, stop.
10. **Record**: progress as issue comments, review output in the PR (no loose files), decisions as ADRs. Never claim done without evidence.
11. **Learn**: a mistake seen a second time becomes a lint rule, test or CI step in the same PR.

No paid-API fallback; tests and CI never call real paid providers.

Exception (owner-approved): `ragas-benchmark.yml` nightly/manual runs, its owner-applied `ragas` PR label, and its spend-capped `live_evals` workflow_dispatch may call the configured paid provider (`live_evals` may pick OpenAI, Google or Anthropic for chat via its `provider` input; embeddings stay OpenAI); never on push or unlabelled pull requests.

## Issues and board

Keep the tracker small and scannable. Templates: `.github/ISSUE_TEMPLATE/` (Task, Bug), `.github/pull_request_template.md`.

- **One issue = one outcome = one PR.** Title `type(scope): verb + outcome`, ≤ 70 chars. Body: `### Goal` (1–3 lines), `### Done when` (testable checkboxes), `### Context` (files, links, out of scope). No repeated workflow rules, model names or bot footers.
- **Labels:** one type (`type:feature|bug|chore|docs|decision`, or `epic`) plus `human` when only the owner can do it. Workflow labels: `agent` (owner only, starts the runner), `blocked`, `codex-fixed`. Optional `area:*`. `legacy:*` labels are history only; never apply them.
- **Board** (Project "Baynun"): Status (Todo → In Progress → In Review → Done; Blocked), Priority (P0 → P3), Epic, Size. Every open task is a sub-issue of one epic.
- **Milestone = scope:** Launch → Next → Later. Every open task has one.
- **Dependencies:** native "Blocked by" links, not text.
- **Duplicates / obsolete:** close with a comment linking the surviving issue or the PR that made it moot (close as duplicate / not planned). Never delete issues.
- **Splits:** new work found while building gets its own issue linked from the PR; don't grow the open one.

## Where to look first

| Task              | Start here                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Auth logic        | `packages/auth/` → then app-specific usage                                                                                           |
| API endpoints     | `packages/api/src/modules/`                                                                                                          |
| Database schema   | `packages/db/src/schema/`                                                                                                            |
| UI components     | `packages/ui/web/`                                                                                                                   |
| Billing           | `packages/billing/{shared,web}/`                                                                                                     |
| Feature flags     | `packages/flags/{shared,web}`                                                                                                        |
| Translations      | `packages/i18n/src/translations/`                                                                                                    |
| Email templates   | `packages/email/src/templates/`                                                                                                      |
| Web pages         | `apps/web/src/app/[locale]/`                                                                                                         |
| Background jobs   | `apps/worker/`                                                                                                                       |
| Product / quality | `docs/README.md` (index), `docs/DECISIONS.md`, `PRD.md`, `ARCHITECTURE.md`, `TESTING.md`, `docs/QUALITY_GATES.md`, `docs/decisions/` |

## Project structure

```
apps/
  web/         Next.js App Router (src/app/[locale]/{(marketing),auth,dashboard,admin})
  worker/      Background job runner (@workspace/worker)
  zapier/      Zapier integration

packages/
  api/         @workspace/api       Hono API, one folder per feature in src/modules/
  auth/        @workspace/auth      Better Auth server + clients (src/client/web.ts)
  billing/     @workspace/billing   Shared + web providers; web/src/providers/selected.ts picks one
  flags/       @workspace/flags     OpenFeature helpers + flags-web
  cms/         @workspace/cms       MDX content (blog, legal)
  db/          @workspace/db        Drizzle schema, migrations, scripts
  email/       @workspace/email     React Email templates + providers
  i18n/        @workspace/i18n      Translations + server/client utils
  shared/      @workspace/shared    Constants, schema, logger, hooks, utils
  storage/     @workspace/storage   S3 storage providers
  analytics/   @workspace/analytics[-web]
  monitoring/  @workspace/monitoring[-web]
  ui/          @workspace/ui[-web]

infra/gcp/     Terraform for Google Cloud
tooling/       oxfmt, oxlint, typescript, vitest, github, scripts, zap
```

## Commands

| Task               | Command                                                    |
| ------------------ | ---------------------------------------------------------- |
| Install deps       | `pnpm install`                                             |
| Dev (all/specific) | `pnpm dev` / `pnpm --filter <app> dev`                     |
| Build              | `pnpm build` / `pnpm --filter <app> build`                 |
| Lint/Format        | `pnpm lint` / `pnpm format`                                |
| Fix lint/format    | `pnpm lint:fix` / `pnpm format:fix`                        |
| Test               | `pnpm with-env pnpm test`                                  |
| Typecheck          | `pnpm with-env pnpm typecheck`                             |
| E2E                | `pnpm test:e2e`                                            |
| Dependency audit   | `pnpm audit:deps`                                          |
| Clean              | `pnpm clean`                                               |
| Services           | `pnpm services:setup` / `services:start` / `services:stop` |
| DB migrate         | `pnpm with-env pnpm -F @workspace/db db:migrate`           |
| DB generate        | `pnpm with-env pnpm -F @workspace/db db:generate`          |
| DB studio          | `pnpm with-env pnpm -F @workspace/db db:studio`            |

Environment: copy the committed templates (the real files are gitignored): `cp .env.example .env` and `cp apps/web/.env.example apps/web/.env.local` (PowerShell: `Copy-Item`). Docker Compose reads the root `.env` too.

Local stack: Postgres + pgvector, RustFS (S3) and Mailpit from `docker-compose.yml`. Setup, ports and seeded logins: README "Getting started". `pnpm services:setup` = start + migrate + seed. Do not run `docker compose down` while others use the shared DB container.

## Security rules

- **Tenancy:** check membership and permission on the server (`enforceMembership`, `enforceOrganizationPermission` in `packages/api/src/middleware.ts`), and filter every tenant query by its workspace or organization id. Never trust an id from the client. Add a test that another workspace is refused.
- **Outbound requests** to a URL a user or tenant can set go through `safeHttpRequest` (`packages/api/src/modules/core/safe-http.ts`), never plain `fetch`.
- **Secrets:** never read, print or commit real env files (`.env`, `.env.local`, `.env.production*`) or keys. The committed `.env.example` templates hold placeholders only: update them when you add a setting. Nothing secret in client or widget code.
- **Production:** no deploys, production data changes or paid provider calls without the owner.

## Architecture boundaries

- Reuse what exists: Better Auth, `@workspace/billing`, `@workspace/storage`, `@workspace/ui-web`. No second system for the same job.
- Vendor model SDKs are imported only in `packages/api/src/modules/ai/provider.ts`. Parsing, embeddings, vector search, escalation and tracing sit behind the interfaces in `packages/api/src/modules/core/contracts/`.
- Applied migrations, stored identifiers and crypto constants never change; add a new migration.
- A decision that is hard to reverse gets an ADR in `docs/decisions/` and a line in `docs/DECISIONS.md`.

## Done means

- Every Done-when item is met, with output from a run after the last change.
- A mocked test does not prove a live integration: say which one ran.
- No deleted tests, lowered thresholds or blanket lint suppressions to get green.
- Docs change in the same PR as the code they describe. One home per fact: link, don't copy. New docs get a row in `docs/README.md`.

## Code conventions

- TypeScript: functional, declarative; no classes
- Naming: `isLoading`, `hasError`, `handleClick`
- File layout: exported component → subcomponents → helpers → types
- Error handling: guard clauses, early returns
- JSX: declarative, minimal curly braces
- Commits: Conventional Commits

## App-specific

**Web:** RSC by default; `use client` only when needed; `Suspense` for client components; `nuqs` for URL state; `@workspace/ui-web`. Next.js 16.4: `proxy.ts` (not middleware); error boundaries use `retry` (not `reset`); TypeScript 7 via project-local `tsc`; locale via `next/root-params` (`~/lib/i18n`).

## Troubleshooting

| Issue            | Fix                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------- |
| Version mismatch | Check `package.json#packageManager`                                                      |
| Services refused | `pnpm services:start`, verify Docker running; port taken: set another `*_PORT` in `.env` |
| Env not loaded   | Copy `.env.example` to `.env` at root; use `pnpm with-env`                               |
| Module issues    | `pnpm clean && pnpm install`                                                             |
