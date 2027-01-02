# ADR-023: Usage survives deletes

## Status

Proposed (2026-12-24), issue #1026. The number may change at merge if another ADR takes it.

## Context

The monthly quota (conversations, AI credits) is counted from `message` rows and AI spend from `ai_cost_event`. Deleting an agent, erasing a contact or the retention sweep deleted those rows, so usage dropped, down to zero, and the workspace could go on for free.

## Options considered

1. **Hide deleted agents instead of deleting them.** Keeps message text the customer asked us to delete, and every reader must filter it.
2. **Write a usage ledger with each reply.** Every place that stores a reply must write it (a missed one is free usage), the current month needs a backfill, and replies stored by the previous release during a deploy or a rollback are missing from it.
3. **Keep the counts when rows are deleted, by database trigger (chosen).** Live rows stay the source. Only what is deleted is carried over, whichever path or release deletes it.

## Decision

- `BEFORE DELETE` triggers on `conversation` and `message` write `deleted_usage`: workspace, UTC month, answered conversations (0 or 1) and credits. No text, ids of people, conversations or agents, and no exact time.
- `countMonthlyUsage` (`packages/api/src/modules/billing/entitlements.ts`) adds live rows and `deleted_usage` in one statement. The quota, the billing page, Home and the quota emails read it; the admin health report has a platform-wide version of the same sum.
- Deleting an agent clears `ai_cost_event.agent_id` instead of deleting the event. A turn that ends after the delete is recorded without the agent.
- The period stays the UTC calendar month for every plan, monthly or yearly, as purchased credits do.
- Deleting the workspace deletes its kept usage.
- WhatsApp template fees follow the same rule (#1101): the triggers of migration 0120 write `deleted_template_send` (workspace, UTC month, template category, count), and `countWhatsAppTemplates` (`packages/api/src/modules/admin/margins/queries.ts`) adds it to the live messages.

## Consequences

- The trigger repeats the credit weight of `replyCredits` in SQL. A new weight needs a migration too; `usage-on-delete.test.ts` compares the two.
- A single deleted message keeps its credits, not its conversation. No code deletes a model reply on its own; a feature that does must handle that.
- Home and analytics still describe the conversations that exist, so their totals can be lower than the quota used.
- The demo workspace's monthly message cap now also counts expired and claimed demos, as its spend cap already did.
- Usage deleted before the migration cannot be restored.
