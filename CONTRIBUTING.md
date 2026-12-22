# Contributing to Baynun

Purpose: guide for human contributors: review questions, upstream updates, older checkouts. Last reviewed: 2026-12-22.

Set up your machine with [Getting started](./README.md#getting-started). [AGENTS.md](./AGENTS.md) is the authoritative source for the workflow (issues, branches, verification, pull requests, merging), commands and code conventions, for people as well as AI agents. Report security vulnerabilities as described in [SECURITY.md](./SECURITY.md).

## Review questions

Ask these of every pull request that touches the area:

- **Tenancy:** is the workspace id checked server-side against the session's membership and role (`enforceMembership`, `enforceOrganizationPermission`)? Can user A reach user B's data?
- **Database:** do indexes for tenant queries lead with `workspace_id` (composite)? Does every foreign key set `onDelete` deliberately (`cascade` for owned rows, `set null` or `restrict` where the row must survive)?
- **SSRF:** do requests to user-supplied URLs go through `packages/api/src/modules/core/safe-http.ts`?
- **Grounding:** does the agent still refuse when retrieval finds nothing above the threshold? Are stored citations limited to chunks that were in the prompt?
- **Tests:** are there negative cases, including cross-workspace access?
- **Boundaries:** is the interface to an external provider clean, and does the change respect the [decision records](./docs/DECISIONS.md)?

## Coming from an older checkout

**Pre-launch checkout.** The last old-brand ids became `baynun` before launch (#945): database user, password and name, seed ids, SQL settings and encryption labels. A local database from before that change cannot be reused: copy the new templates over your `.env` files, stop the old containers if they still hold the ports (`docker ps`, then `docker stop`), and run `pnpm services:setup` on fresh volumes. Delete the old volumes with `docker volume rm` once you no longer need them.

**Old `turbostarter` stack.** The compose project is now `baynun`, so old `turbostarter_postgres_data` and `turbostarter_s3_data` volumes are not reused and the new stack starts empty. Dev data is disposable; to keep a database, dump it from the old container before stopping it and restore it into the new one.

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
pnpm format && pnpm lint && pnpm with-env pnpm typecheck && pnpm with-env pnpm test && pnpm audit:deps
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
