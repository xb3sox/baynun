# ADR-008: Background Ingestion & Job Queue Architecture

## Status

Accepted (2026-11-17). Amendment proposed in ADR-020 (2026-12-08).

## Context & Purpose

Document ingestion, layout parsing, chunk embedding generation, and website crawling are compute-intensive operations that frequently exceed standard HTTP request timeouts (10s–30s). Executing these operations synchronously inside the Next.js/Hono API request lifecycle risks connection drops, memory exhaustion, and degraded customer responsiveness. We must establish an asynchronous background job processing architecture.

## Current Repository Capability

TurboStarter Core does not include a dedicated message broker (e.g. RabbitMQ or Redis BullMQ). TurboStarter documentation (`/docs/web/background-tasks/overview.mdx`) recommends Trigger.dev for dedicated monorepo workers, Inngest for event-driven orchestration, or QStash for serverless HTTP callbacks.

## Options Considered

1. **Option A: Redis + BullMQ worker service.**
   - _Pros:_ Standard Node.js background queue.
   - _Cons:_ Requires operating and securing a Redis container or managed cluster; introduces another state store outside PostgreSQL.
2. **Option B: PostgreSQL-Native Queue (pgmq / Drizzle transactional jobs) (Recommended for Phase 1 & Staging).**
   - _Pros:_ Zero additional infrastructure; leverages existing PostgreSQL 18 container; guarantees transactional consistency (job created in same transaction as `data_source` metadata); idempotent state transitions.
   - _Cons:_ High-throughput polling can add minor query load to PostgreSQL if not indexed properly.
3. **Option C: Inngest / Trigger.dev Integration (Recommended for Production Scale).**
   - _Pros:_ Built-in durable steps, automatic retries, visual tracing, zero serverless timeouts.
   - _Cons:_ Adds third-party SaaS dependency or self-hosted server.

## Architecture Decision

- **Phase 1 & Local Development:** Implement transactional, polling-based background worker using PostgreSQL table `ingestion_job` in `@workspace/db`. Jobs are claimed with `FOR UPDATE SKIP LOCKED` to support concurrent processing without race conditions.
- **Phase 2 & Production:** Wrap job dispatch behind an internal `IJobQueue` interface so the execution engine can transition seamlessly to Trigger.dev or Inngest as document volume scales.

## Security & Reliability Controls

- Bounded retries: maximum 3 execution attempts before routing to terminal failure state.
- Idempotency key derived from SHA-256 hash of source content.
- Automatic stale job reaper resets jobs stuck in `processing` for > 15 minutes.

## Evaluation

- **Compatibility:** 100% native PostgreSQL and Drizzle ORM.
- **License:** PostgreSQL License.
- **Cost & Operational Burden:** Zero incremental infrastructure cost in Phase 1.
- **Replacement Path:** Abstracted behind `IJobQueue` interface.

## Decision & Recommendation

Adopt **Option B** (PostgreSQL transactional queue with `SKIP LOCKED`) for Phase 1, migrating to **Option C** via `IJobQueue` in production.

## Required Approval

Approved (2026-11-17).
