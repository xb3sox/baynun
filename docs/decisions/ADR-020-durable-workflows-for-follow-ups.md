# ADR-020: Durable Workflows for Follow-ups and Campaigns

## Status

Proposed (2026-12-08). Decision waits on spike #501 and the owner's approval. Amends ADR-008 Option C.

## Context

ADR-008 runs background work on a Postgres `FOR UPDATE SKIP LOCKED` worker and names Inngest or Trigger.dev as the production target (Option C). Two things changed:

- Outbound (#483) needs multi-day waits (send, wait for a reply, follow up), throttled sends per workspace, retries and idempotency. The current worker has scheduled and retried jobs but no durable multi-step state.
- A private or on-premise option is under decision (#496). Anything shipped to a customer must be self-hostable under a permissive licence.

Automation rules (#479) do not need a new engine: they are short jobs the existing worker already runs.

## Options (licences read from each project's licence file, 2026-12-08)

| Option                                                              | Licence                                      | Runs as                                  | Notes                                                                                                                          |
| ------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Keep the `SKIP LOCKED` worker, add a `run_at` column and step state | in repo                                      | existing worker                          | Least new code to learn; we own every edge case (restarts mid-wait, replays).                                                  |
| **DBOS Transact TS**                                                | MIT                                          | library in `apps/worker` on our Postgres | No extra service; durable steps, queues with concurrency limits, scheduling.                                                   |
| **Workflow DevKit** (`workflow`, `@workflow/world-postgres`)        | Apache-2.0                                   | library + compiler plugin                | Postgres "world" is a reference implementation on graphile-worker. Integrations for Next.js, Nitro, Vite, Nest; none for Hono. |
| Trigger.dev                                                         | Apache-2.0                                   | separate service                         | Adds a service to run and ship on-prem.                                                                                        |
| Inngest                                                             | Server: SSPL 1.0 (Apache 2.0 future licence) | separate service                         | SSPL server is unfit for on-prem distribution.                                                                                 |

## Decision (proposed)

1. Keep the existing worker for short jobs and automation rules (#479).
2. Add an `IWorkflowEngine` port for durable multi-step flows, with a fake for tests.
3. Default adapter: **DBOS Transact TS**, unless spike #501 shows Workflow DevKit fits `apps/worker` and Hono without build friction.
4. Remove Inngest from ADR-008 Option C.

## Consequences

- No new service for SaaS or on-prem; durable state lives in our Postgres and backups.
- A new dependency in the worker (PR gets the `human` label).
- Tests run the flow with a fake clock and no network.

## Required Approval

Owner, after spike #501.
