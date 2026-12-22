# ADR-015: Inbox automation event capture and loop guard

## Status

Proposed (2026-12-09), issue #479. The number may change at merge if another ADR takes it.

## Context

Inbox automation rules run on three events: conversation created, visitor message received, conversation updated (status, priority, assignee, team, label added). These writes happen on many code paths: the widget and hosted chat, WhatsApp and email webhooks, the AI handoff, staff inbox routes, team routing, macros and rules themselves. Rules must run in the worker (ADR-008: Postgres queue, `FOR UPDATE SKIP LOCKED`), once per event, and a rule's own actions must never trigger it again.

## Options considered

1. **Emit events from each service call.** Every writer must remember to enqueue; a missed path silently skips rules.
2. **`json-rules-engine` plus an app-level event bus.** A new dependency, and the bus still needs every writer to publish.
3. **Postgres triggers write an outbox row (chosen).** `AFTER` triggers on `conversation`, `message` (visitor rows) and `conversation_label` call one function that inserts into `automation_event`, in the writer's own transaction.

## Decision

- Triggers enqueue only while the workspace has an enabled rule for that event (one indexed lookup), so workspaces without rules pay nearly nothing.
- Conversation events coalesce per transaction (unique `conversation_id, tx_id, rule_chain`): a change touching several fields runs the rules once.
- Every event has a root: the staff, visitor or system change that started it (the event itself unless rule actions caused it; `root_event_id`).
- The worker claims events with `SKIP LOCKED` and a lease, runs each enabled rule in its own transaction holding the conversation row, and writes `automation_rule_run` (unique `rule_id, root_event_id`) in that same transaction: a rule acts at most once per root change. A retried event never runs a rule twice, and neither do the events other rules' actions cause (one staff change sends one canned reply, whatever the rule order or which worker takes which event first).
- Loop guard: before a rule's actions the transaction sets `baynun.automation_chain` and `baynun.automation_root` (transaction-local; renamed by migration 0114, #945) to the event's chain plus the rule, and the event's root. The trigger copies them into the new event's `rule_chain` and `root_event_id`; a rule never runs on an event whose chain names it, and chains stop at 5 rules.
- Conditions are a Zod-typed list stored per rule (no rules engine dependency). Actions reuse the inbox guards, the handoff state machine, team routing (#478), canned responses and the WhatsApp outbox (24-hour window).
- Finished events are deleted; runs and events that failed for good are pruned after 30 days.

## Consequences

- Any new write path gets automation for free; a new event type needs a trigger change in a migration.
- The trigger function is hand-written SQL appended to the drizzle migration (drizzle cannot express it).
- Durable multi-day flows remain out of scope (ADR-020 proposal, #483).
