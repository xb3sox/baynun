---
name: verify
description: "Prove a Baynun change works by running the real app and trying to break it. Use before opening a PR or saying done, for any change to what the web app, API, widget or worker does. Not for docs-only or test-only changes."
---

# Verify

Goal: find the bug before the owner does. Unit tests passing is not enough. This adds to the gates in `AGENTS.md` step 5; it does not replace them.

Run everything from your worktree root, in Git Bash.

## 1. Pick what to prove

Read the diff against `origin/main` and the issue's Done-when list. Write down the user journeys it can break, including one neighbour that shares the code.

## 2. Start your own copy

The Docker database is shared, so never verify on the default one. Pick a free port and a database name of your own:

```bash
export PORT=3107 DB=baynun_verify_myslug
export DATABASE_URL="postgresql://baynun:baynun_local_dev@localhost:54329/$DB"
export URL="http://localhost:$PORT" NEXT_PUBLIC_URL="http://localhost:$PORT" E2E_BASE_URL="http://localhost:$PORT"
export AI_CHAT_PROVIDER=offline AI_EMBEDDING_PROVIDER=offline BILLING_PROVIDER=sandbox
export AUTH_RATE_LIMIT_MULTIPLIER=10 IP_RATE_LIMIT_MULTIPLIER=10 AUTH_BREACHED_PASSWORD_CHECK=false
export PLAYWRIGHT_HTML_OPEN=never
```

Shell variables may not survive between tool calls: set them again in each one that needs them.

New worktree: `pnpm install --frozen-lockfile` and copy the env templates (README, "Getting started"). Services down: `pnpm services:start`. Then:

```bash
docker compose -p baynun exec -T db psql -U baynun -d baynun -c "create database $DB"
pnpm with-env pnpm -F @workspace/db db:setup
```

Start web and worker as a background task, and wait for `$URL/api/health` to return 200:

```bash
pnpm with-env turbo dev --env-mode=loose --filter=web --filter=@workspace/worker
```

Need realistic data on screen? Add `pnpm with-env pnpm -F @workspace/db db:seed:demo`. Logins are in the README, "Sign in".

## 3. Run the journeys that match

Specs live in `apps/web/e2e/specs/`. Name only the ones your change touches:

```bash
pnpm --filter web exec playwright test <spec> <spec> --project=chrome --project=chrome-authenticated --workers=2
```

- The first visit to a page compiles it, so the first run can time out. Rerun once. The same failure twice is real.
- Skip `visual*` specs here: their baselines come from Linux CI. Never refresh them to get green.
- No spec covers the change? Add one.

## 4. Try to break it

Open the changed screens in a real browser and use them. Try what fits:

- **Language:** `/ar` first, then `/en`. Right-to-left layout, long Arabic text, mixed Arabic and English.
- **Screens:** 375 px and 1440 px, light and dark, keyboard only.
- **Input:** empty, huge, wrong type, pasted junk, double click on submit.
- **Flow:** refresh halfway, back button, two tabs, signed out in the middle.
- **Failure:** API error, slow reply, empty list, worker stopped.
- **Tenancy:** another workspace's id, a lower role. Both must be refused.
- **Widget:** changed `apps/web/widget/`? Run `pnpm widget:build` first or you test the old one. Then run the `widget` specs, which load it on a page with hostile CSS.

Watch the browser console and the server log. An error you did not cause on purpose is a finding.

Found a bug in your change: write a failing test, fix it, then repeat steps 3 and 4. Found an old bug: report it, don't grow the PR.

## 5. Clean up

Stop only the dev task you started, then drop only your own database:

```bash
docker compose -p baynun exec -T db psql -U baynun -d baynun -c "drop database $DB with (force)"
```

Never run `docker compose down`. Check `git status`: don't commit files the dev server regenerated.

## 6. Report

Short, for the PR:

- **Ran:** commands and their results
- **Tried to break:** what you did and what happened
- **Found:** bugs, fixed or open
- **Not checked:** what and why

App did not start? Say so and paste the error. AI replies here come from the offline provider, so say that live AI was not tested.
