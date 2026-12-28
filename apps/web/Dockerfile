# syntax=docker/dockerfile:1.12
#
# Baynun web app (Next.js standalone server + Hono API), ADR-011.
# Build from the REPO ROOT (the build context is the whole monorepo):
#
#   docker build -f apps/web/Dockerfile -t baynun-web:<sha> \
#     --build-arg URL=... --build-arg NEXT_PUBLIC_URL=... (see below) \
#     --secret id=DATABASE_URL,env=DATABASE_URL ... .
#
# Full variable list and the deploy steps: docs/runbooks/deploy.md.
#
# Why the build needs configuration: `next build` runs in production mode, and
# the production-config guard (packages/api/src/production-config.ts) runs while
# Next loads env.config.ts. It refuses to build without every required setting.
# NEXT_PUBLIC_* values are also inlined into the browser bundle, so an image is
# built per environment.
#
# Secrets are BuildKit secrets: mounted as env vars for the single build RUN
# step only, never written to a layer, never ARG/ENV (those show up in
# `docker history` and the image config). Non-secret settings are build args.
# The runtime container gets the full set again from the host's secret store.

ARG NODE_IMAGE=node:24.23.0-alpine3.24@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1 \
    NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
# pnpm version comes from package.json#packageManager.
COPY package.json ./
RUN corepack enable && corepack install

# ---------------------------------------------------------------------------
# Download every package named in the lockfile (cached until the lockfile changes).
FROM base AS fetch
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
# The store is part of this layer (not a cache mount), so a CI layer cache
# restores it and the offline install below never hits the network.
RUN pnpm fetch --store-dir /pnpm/store

# ---------------------------------------------------------------------------
FROM fetch AS build
COPY . .
# The workspace uses nodeLinker: hoisted, which installs every project's
# dependencies (a --filter does not narrow it); the final stage keeps only the
# traced standalone output. --ignore-scripts: the root postinstall runs
# `pnpm dlx sherif@latest` (an unpinned network fetch, lint only); no runtime
# dependency needs a script (native packages ship prebuilt binaries as
# optional dependencies).
RUN pnpm install --frozen-lockfile --offline --ignore-scripts \
      --store-dir /pnpm/store

# Non-secret build settings (public URLs, names, provider choices).
ARG URL
ARG BETTER_AUTH_URL
ARG NEXT_PUBLIC_URL
ARG NEXT_PUBLIC_PRODUCT_NAME=Baynun
ARG NEXT_PUBLIC_DEFAULT_LOCALE=ar
ARG NEXT_PUBLIC_POSTHOG_KEY
ARG NEXT_PUBLIC_POSTHOG_HOST
ARG NEXT_PUBLIC_AUTH_PASSWORD
ARG NEXT_PUBLIC_AUTH_MAGIC_LINK
ARG NEXT_PUBLIC_AUTH_EMAIL_OTP
ARG NEXT_PUBLIC_AUTH_PASSKEY
ARG NEXT_PUBLIC_AUTH_ANONYMOUS
ARG NEXT_PUBLIC_GOOGLE_ONE_TAP_CLIENT_ID
ARG NEXT_PUBLIC_THEME_MODE
ARG NEXT_PUBLIC_THEME_COLOR
ARG NEXT_PUBLIC_C15T_BACKEND_URL
# Beta flags (#849), read at build time; off unless "true".
ARG NEXT_PUBLIC_FLAG_WHATSAPP_CONNECT=false
ARG NEXT_PUBLIC_FLAG_COMPETITOR_PAGES=false
ARG PRODUCT_NAME=Baynun
ARG DEFAULT_LOCALE=ar
ARG CONTACT_EMAIL
ARG EMAIL_FROM
ARG TRUSTED_PROXY_PROVIDER
ARG S3_BUCKET
ARG S3_ENDPOINT
ARG S3_REGION
ARG NODEMAILER_HOST
ARG NODEMAILER_PORT
ARG AI_CHAT_PROVIDER
ARG AI_EMBEDDING_PROVIDER
ARG AI_CHAT_MODEL
ARG AI_UTILITY_MODEL
ARG AI_BASE_URL
ARG AI_MODEL_PRICES
ARG MOYASAR_PUBLISHABLE_KEY
# The ZATCA seller profile (public: it is printed on every invoice). The build
# check refuses a live payment key without it (production-config.ts).
ARG ZATCA_SELLER_NAME_AR
ARG ZATCA_SELLER_NAME_EN
ARG ZATCA_SELLER_VAT_NUMBER
ARG ZATCA_SELLER_CR_NUMBER
ARG ZATCA_SELLER_ADDRESS_LINE_1
ARG ZATCA_SELLER_ADDRESS_LINE_2
ARG ZATCA_SELLER_CITY
ARG ZATCA_SELLER_POSTAL_CODE
ARG ZATCA_INVOICE_PREFIX
# CI and local image tests only: relaxes the https/localhost rules while URL is
# localhost (production-config.ts). Never set it for a real environment. It
# lives in this build stage only, not in the final image.
ARG ALLOW_LOCAL_PRODUCTION

ENV NODE_ENV=production

# `turbo build` runs the cms and theme builds first (^build). Loose env mode:
# Next reads settings (CONTACT_EMAIL, ...) that turbo.json does not list.
# Then, still inside this step, fail if any build output contains a secret
# value or the database password (NODEMAILER_USER is left out: often a
# public mailbox address; values under 16 characters are skipped:
# too likely to match by chance; the public CI fixtures listed in
# production-config.ts trip it, so image builds use their own test values).
# A scan error fails too. The output never depends on secret values, so
# BuildKit may reuse this layer when only a secret changed; the same guard
# runs again when the containers start. Stripe is the selected billing
# provider (#839), so its keys are required; the Moyasar keys are optional
# until Moyasar is re-selected.
RUN --mount=type=secret,id=DATABASE_URL,env=DATABASE_URL,required=true \
    --mount=type=secret,id=BETTER_AUTH_SECRET,env=BETTER_AUTH_SECRET,required=true \
    --mount=type=secret,id=SECRETS_ENCRYPTION_KEY,env=SECRETS_ENCRYPTION_KEY,required=true \
    --mount=type=secret,id=S3_ACCESS_KEY_ID,env=S3_ACCESS_KEY_ID,required=true \
    --mount=type=secret,id=S3_SECRET_ACCESS_KEY,env=S3_SECRET_ACCESS_KEY,required=true \
    --mount=type=secret,id=NODEMAILER_USER,env=NODEMAILER_USER,required=true \
    --mount=type=secret,id=NODEMAILER_PASSWORD,env=NODEMAILER_PASSWORD,required=true \
    --mount=type=secret,id=STRIPE_SECRET_KEY,env=STRIPE_SECRET_KEY,required=true \
    --mount=type=secret,id=STRIPE_WEBHOOK_SECRET,env=STRIPE_WEBHOOK_SECRET,required=true \
    --mount=type=secret,id=MOYASAR_SECRET_KEY,env=MOYASAR_SECRET_KEY \
    --mount=type=secret,id=MOYASAR_WEBHOOK_SECRET,env=MOYASAR_WEBHOOK_SECRET \
    --mount=type=secret,id=OPENAI_API_KEY,env=OPENAI_API_KEY \
    pnpm turbo build --filter=web --env-mode=loose \
 && DATABASE_PASSWORD="$(node -e 'try{process.stdout.write(decodeURIComponent(new URL(process.env.DATABASE_URL).password))}catch{}')" \
 && export DATABASE_PASSWORD \
 && for name in DATABASE_URL DATABASE_PASSWORD BETTER_AUTH_SECRET \
      SECRETS_ENCRYPTION_KEY S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY \
      NODEMAILER_PASSWORD STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET \
      MOYASAR_SECRET_KEY MOYASAR_WEBHOOK_SECRET OPENAI_API_KEY; do \
      value="$(printenv "$name" || true)"; \
      [ "${#value}" -ge 16 ] || continue; \
      rc=0; \
      grep -rqF -- "$value" apps/web/.next packages/cms/.content-collections || rc=$?; \
      if [ "$rc" -ne 1 ]; then \
        echo "Secret check failed for $name (grep exit $rc; 0 means found in the build output)" >&2; \
        exit 1; \
      fi; \
    done

# The standalone server does not serve these unless they sit next to it.
RUN cp -r apps/web/public apps/web/.next/standalone/apps/web/public \
 && cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static

# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app

# App files stay root-owned (read-only for the server); only the Next cache
# (ISR / image optimizer) is writable.
COPY --from=build /app/apps/web/.next/standalone ./
RUN mkdir -p apps/web/.next/cache && chown node:node apps/web/.next/cache

USER node
EXPOSE 3000

# Liveness only: /api/health answers before the rate limiter and does not
# touch the database (packages/api/src/monitor.ts).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Node is PID 1 so SIGTERM reaches the server directly.
CMD ["node", "apps/web/server.js"]
