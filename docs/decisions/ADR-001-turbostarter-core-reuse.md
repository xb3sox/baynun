# ADR-001: TurboStarter Core Reuse & Architectural Foundations

## Status

Accepted (Subject to Phase 0 Human Review)

## Context & Purpose

Baynun requires a robust SaaS backbone for tenant isolation, user authentication, role-based access control, subscription billing, file storage, email delivery, and a responsive web dashboard. The repository already contains TurboStarter Core, a complete enterprise-grade SaaS starter. We must decide whether to build custom foundations, adopt third-party monolithic SaaS platforms, or extend TurboStarter Core.

## Current Repository Capability

TurboStarter Core provides:

- Better Auth 1.7.10 with organizations, invitations, passkeys, 2FA, OTP, and Drizzle ORM adapter.
- Granular RBAC (`packages/auth/src/rbac/`) tied to organization roles.
- Multi-provider billing engine (`packages/billing/`) supporting Stripe, Polar, Lemon Squeezy, and Dodo Payments.
- S3-compatible unified storage (`packages/storage/`) with signed URL capabilities.
- Hono 4.13.7 API mounted at `/api` with Zod validation and rate limiting middleware.
- Next.js 16.4 App Router dashboard with `@workspace/ui-web` Tailwind v4 design system.

## Options Considered

1. **Option A: Rebuild foundations from scratch or introduce parallel systems.**
   - _Pros:_ Fully customized schemas with zero template legacy.
   - _Cons:_ Massive time and cost duplication; re-implementing auth, billing webhooks, passkeys, and UI from scratch; violates repository rules.
2. **Option B: Adopt a third-party proprietary backend (e.g. Firebase or proprietary BaaS).**
   - _Pros:_ Offloaded operational burden.
   - _Cons:_ High recurring cost, vendor lock-in, data sovereignty challenges, incompatible with TurboStarter license value.
3. **Option C: Extend TurboStarter Core natively (Recommended).**
   - _Pros:_ Reuses verified, battle-tested foundations; immediate feature velocity; zero duplicate entities; maintains high type-safety across monorepo packages.
   - _Cons:_ Must adhere strictly to TurboStarter package boundaries and conventions.

## Evaluation

- **Compatibility:** Native. TurboStarter packages already compile and interact cleanly.
- **Maintenance Status:** Actively maintained, uses latest ecosystem dependencies (React 19, Next.js 16.4, Node 24).
- **License:** Governed by TurboStarter Core EULA (End Product creation permitted).
- **Security & Privacy:** High. Uses secure HTTP-only session cookies, parameterized SQL via Drizzle, CSRF protections, and trusted origin verification.
- **Cost & Operational Burden:** Zero incremental SaaS licensing cost for foundations; uses standard PostgreSQL and Docker.
- **Replacement Path:** Modules are abstracted behind workspace package entry points (`@workspace/auth`, `@workspace/db`, etc.).

## Decision & Recommendation

Adopt **Option C**. Treat TurboStarter Core as the single authoritative foundation for all tenancy, authentication, authorization, billing, storage, and UI primitives. Map Baynun product concepts directly to TurboStarter entities without creating parallel systems.

## Required Approval

Human review required prior to Phase 1 implementation.
