# TurboStarter Core Repository Audit & Assessment

> **Archived 2026-12-15 (#843).** Point-in-time report from the project start. Replaced by GitHub issues and the board for gaps, and the [docs index](../../README.md) for current docs.

**Date:** 2026-11-05  
**Assessment Phase:** Phase 0 Extension (Discovery, Technology Evaluation & Planning)  
**Assessor:** Wasil Engineering  
**Repository Identity:** TurboStarter Core Monorepo (`core`)  
**Git Origin:** `git@github.com:turbostarter/core`  
**Current Branch:** `main`  
**Status:** Clean baseline with local extension package deletions pending staging review.

---

## 1. Executive Summary & Material Gap Summary

This assessment audits the existing repository state, architectural capabilities, toolchain, dependencies, and licensing terms of TurboStarter Core before initiating the Wasil customer AI operations platform build.

### Material Gap Analysis: What Exists vs What Must Be Built

| Capability Domain               | TurboStarter Core Capability                         | Identified Gap                                                       | Architectural Resolution                                                                                                    |
| :------------------------------ | :--------------------------------------------------- | :------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| **SaaS Tenancy & Auth**         | Better Auth, Passkeys, 2FA, `organization`, `member` | None (Direct 1:1 reuse)                                              | Map Wasil "Workspace" directly to TurboStarter `organization`.                                                              |
| **Subscription Billing**        | Stripe, Polar, Lemon Squeezy, Dodo Payments          | AI usage quotas not linked to subscription tiers                     | Extend `@workspace/billing` with workspace quota checks (agents count, storage MB, message credits).                        |
| **Document Ingestion**          | S3 presigned URLs in `@workspace/storage`            | No file parsing, layout extraction, or semantic chunking             | Implement `IDocumentParser` (pure-TS parser for Phase 1, containerized Docling for Phase 2).                                |
| **Vector Storage & Search**     | Standard PostgreSQL 18 in `docker-compose.yml`       | No vector extension (`pgvector`) and no hybrid dense/sparse search   | Deploy Qdrant container as primary retrieval engine behind `IVectorStore`; keep `pgvector` as fallback adapter.             |
| **Grounded Answer & Citations** | Basic single-turn AI streaming demo                  | No source chunk citations, no relevance scoring, no refusal protocol | Implement `IModelGateway` using Vercel AI SDK with XML context isolation, relevance thresholding (0.65), and refusal rules. |
| **Embeddable Widget**           | Web and mobile apps only                             | No embeddable third-party client script                              | Build lightweight (<20KB) asynchronous `widget.js` rendering inside Shadow DOM with domain allowlist validation.            |
| **Human Escalation**            | None                                                 | No live agent helpdesk integration                                   | Implement `IEscalationProvider` connecting to Chatwoot Community Edition via REST API and signed webhooks.                  |
| **AI Observability & Tracing**  | Standard Pino logger & Sentry errors                 | No LLM trace waterfalls, prompt versioning, or token cost ledgers    | Implement `ITraceProvider` connecting to Langfuse via OpenTelemetry standards with PII redaction.                           |

---

## 2. Environment & Toolchain Verification

| Item                   | Discovered Value                                                      | Source / Verification Method                 | Status          |
| :--------------------- | :-------------------------------------------------------------------- | :------------------------------------------- | :-------------- |
| **Node.js Engine**     | `>=24.0.0` (Active: Node 24)                                          | `package.json#engines`, `.nvmrc`             | VERIFIED        |
| **Package Manager**    | `pnpm@12.4.1`                                                         | `package.json#packageManager`                | VERIFIED        |
| **Build Orchestrator** | Turborepo `2.11.2`                                                    | `turbo.json`, `package.json#devDependencies` | VERIFIED        |
| **Linter / Formatter** | `oxlint`, `oxfmt` (via `@workspace/oxlint`, `@workspace/oxfmt`)       | `package.json#scripts`, `tooling/`           | VERIFIED        |
| **Test Runner**        | `vitest@4.1.11`                                                       | `vitest.config.ts`, `package.json`           | VERIFIED        |
| **Git Working Branch** | `main` tracking `origin/main`                                         | `git status`, `git branch`                   | VERIFIED        |
| **Docker Services**    | PostgreSQL 18-Alpine (`5432`), Mailpit (`1025`/`8025`)                | `docker-compose.yml`                         | VERIFIED        |
| **TurboStarter MCP**   | Server reachable via active session; `.mcp.json` file missing on disk | MCP query test passed; file check failed     | ACTION REQUIRED |

### TurboStarter MCP Configuration Status

- **Agent Environment:** Connected to `turbostarter` MCP server via runtime harness; successfully queried documentation (`/docs/web/internationalization/overview.mdx`, `/docs/web/recipes/ai-kit.mdx`, etc.).
- **Repository Disk State:** Local `.mcp.json` is missing in root directory.
- **Required Configuration for Human Action:**
  ```json
  {
    "mcpServers": {
      "turbostarter": {
        "type": "http",
        "url": "https://www.turbostarter.dev/mcp"
      }
    }
  }
  ```
  _Note:_ Per Phase 0 rules, `.mcp.json` has NOT been created or modified automatically. Findings requiring MCP verified from active runtime MCP.

---

## 3. Monorepo Structure & Package Inventory

### Applications (`apps/`)

- [apps/web](../../../apps/web): Next.js 16.4.1 App Router application (`src/app/[locale]/{(marketing),admin,auth,dashboard,waitlist}`). Includes React 19, `@tanstack/react-query`, `nuqs`, `@ai-sdk/react`, and Streamdown.
- `apps/mobile` (removed): Expo Router mobile application (`0.88.0`).
- _Note on Extension:_ `apps/extension` and extension packages have been deleted in working copy unstaged changes. Out of scope for Wasil MVP.

### Packages (`packages/`)

- [packages/api](../../../packages/api): Hono 4.13.7 RPC/REST API mounted at `/api`. Features modular router architecture (`admin`, `ai`, `auth`, `billing`, `organization`, `user`), Zod validation middleware, rate limit/latency handlers, and `@ai-sdk/openai` integration.
- [packages/auth](../../../packages/auth): Better Auth 1.7.10 implementation with Drizzle adapter. Features passkeys, 2FA, anonymous users, magic link, email OTP, organization management with invitations, and fine-grained RBAC.
- [packages/db](../../../packages/db): Drizzle ORM 0.45.2 on PostgreSQL 18. Schema covers `auth.ts` (users, sessions, accounts, verifications, passkeys, 2FA, organizations, members, invitations) and `billing.ts` (customers, subscriptions, orders).
- [packages/billing](../../../packages/billing): Comprehensive multi-provider billing engine with providers for Stripe, Polar, Lemon Squeezy, and Dodo Payments. Handles checkout sessions, customer portal, seat synchronization, usage reporting, and verified webhooks.
- [packages/storage](../../../packages/storage): Unified S3 storage abstraction supporting AWS S3, Cloudflare R2, MinIO, or Supabase Storage with presigned upload, signed read, and delete operations.
- [packages/email](../../../packages/email): React Email templates with pluggable providers (Nodemailer for Mailpit, Resend, Postmark, SendGrid, Mailgun, Plunk).
- [packages/i18n](../../../packages/i18n): i18next type-safe localization abstraction supporting English (`en`) and Spanish (`es`) out of the box, with RTL readiness.
- [packages/flags](../../../packages/flags): OpenFeature feature flagging with GrowthBook, PostHog, and In-Memory providers.
- [packages/analytics](../../../packages/analytics): Unified analytics reporting (PostHog, Google Analytics).
- [packages/monitoring](../../../packages/monitoring): Sentry and PostHog error and performance tracking.
- [packages/shared](../../../packages/shared): Cross-package constants, schemas, Pino logger, error handling classes (`HttpException`), and utilities.
- [packages/ui](../../../packages/ui): `@workspace/ui-web` Tailwind CSS v4 design system with 45+ accessible primitives, data-table, and chat components (`bubble`, `message`, `message-scroller`).

---

## 4. Audit Limitations & Risks

1. **Git State:** `apps/extension` and its dependent packages show deleted uncommitted changes. These must remain untouched in Phase 0.
2. **PostgreSQL Container:** `docker-compose.yml` specifies `postgres:18-alpine` without the `vector` extension pre-installed. Deploying Qdrant via Docker avoids modifying the base PostgreSQL container.
3. **EULA Seat Compliance:** Each developer and contributor must hold a valid TurboStarter seat license. Commercial distribution is restricted to End Products and must not redistribute the boilerplate itself.
