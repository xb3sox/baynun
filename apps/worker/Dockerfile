# syntax=docker/dockerfile:1.12
#
# Baynun background worker (ingestion, WhatsApp outbox, appointment notices,
# Moyasar reconciliation), ADR-011. Build from the REPO ROOT:
#
#   docker build -f apps/worker/Dockerfile -t baynun-worker:<sha> .
#
# The build takes no configuration and no secrets: the worker reads everything
# at start, and the production-config guard runs first (apps/worker/src/cli.ts).
# The final stage runs the bundled JS (`pnpm --filter @workspace/worker build`,
# apps/worker/build.ts) on production dependencies only: no tsx, no devDeps.
#
# The database migrations need drizzle-kit (a devDependency), so they run from
# the `migrate` target of this file (the whole workspace):
#
#   docker build -f apps/worker/Dockerfile --target migrate \
#     -t baynun-worker-migrate:<sha> .
#
# See docs/runbooks/deploy.md.

ARG NODE_IMAGE=node:24.23.0-alpine3.24@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
# pnpm version comes from package.json#packageManager.
COPY package.json ./
RUN corepack enable && corepack install

# ---------------------------------------------------------------------------
# Download every package named in the lockfile (cached until the lockfile
# changes). The store is part of this layer, so a CI layer cache restores it.
FROM base AS fetch
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN pnpm fetch --store-dir /pnpm/store

# ---------------------------------------------------------------------------
FROM fetch AS install
COPY . .
# The workspace uses nodeLinker: hoisted, which installs every project's
# dependencies (a --filter does not narrow it). --ignore-scripts: the root
# postinstall runs `pnpm dlx sherif@latest` (an unpinned network fetch, lint
# only); no worker dependency needs an install script.
RUN pnpm install --frozen-lockfile --offline --ignore-scripts \
      --store-dir /pnpm/store

# ---------------------------------------------------------------------------
# Migration image: the whole workspace, drizzle-kit and tsx included. Not the
# default target; it never runs the worker.
FROM ${NODE_IMAGE} AS migrate
ENV NODE_ENV=production
WORKDIR /app
COPY --from=install /app/package.json ./package.json
COPY --from=install /app/node_modules ./node_modules
COPY --from=install /app/packages ./packages
USER node
WORKDIR /app/packages/db
CMD ["node", "/app/node_modules/drizzle-kit/bin.cjs", "migrate"]

# ---------------------------------------------------------------------------
# Bundle the worker (workspace .ts inlined, npm packages left as imports),
# then copy it out with its production dependencies only. The worker's
# `dependencies` are exactly the npm packages the bundle imports; the
# @workspace/* packages are devDependencies (inlined), so their trees and the
# toolchain their peers resolve (tsx, vitest, drizzle-kit, next) stay out
# (apps/worker/src/test/build.test.ts checks this). `pnpm deploy` reads the
# packages from the fetched store; it may still fetch registry metadata for
# the lockfile's supply-chain check.
FROM install AS build
RUN pnpm --filter @workspace/worker build
RUN pnpm --filter @workspace/worker deploy --prod --ignore-scripts \
      --store-dir /pnpm/store /out
# typescript arrives only as an optional, types-only peer of envin and
# i18next; nothing loads it at runtime.
RUN rm -rf /out/node_modules/typescript /out/node_modules/@typescript \
      /out/node_modules/.bin/tsc /out/node_modules/.bin/tsserver

# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runner
ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=512"
WORKDIR /app

# Root-owned, read-only for the worker; it writes only its heartbeat file in
# the OS temp directory.
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /app/apps/worker/dist ./dist

USER node

# The worker touches this file every 15s while running and stops on shutdown.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "const s=require('fs').statSync(require('path').join(require('os').tmpdir(),'baynun-worker.alive'));process.exit(Date.now()-s.mtimeMs<60000?0:1)"]

# The worker drains for up to 30s after SIGTERM, then closes its DB pool:
# run it with a stop grace period above that (docker run --stop-timeout 45,
# compose stop_grace_period: 45s); Docker's 10s default kills it mid-drain.
# Node runs as PID 1 so SIGTERM reaches the worker's drain handler directly
# (a pnpm launcher in between may not forward it).
CMD ["node", "--enable-source-maps", "dist/cli.js"]
