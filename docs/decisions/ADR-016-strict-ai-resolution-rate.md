# ADR-016: Conversation outcome and the strict AI resolution rate

## Status

Proposed (2026-12-09), issue #607. The number may change at merge if another ADR takes it.

## Context

Owners need to know how many conversations the assistant resolves on its own. A loose rate ("the AI replied and nobody escalated") flatters the product: a customer who gave up, was unhappy, or came back the next day about the same problem looks resolved. Intercom Fin publishes a stricter definition. The analysis job (#477) already reads every conversation once it goes quiet, and the chat pipeline already records the unresolved signal (an AI refusal, which also feeds `unresolved_inquiry`).

## Decision

- The analysis call also returns an `outcome`: `resolved`, `lead`, `booked`, `escalated`, `unresolved` or `ongoing`. It is stored on `conversation_analysis.outcome` (enum `conversation_outcome`, migration 0087).
- What the database knows overrides the model (`analysis/outcome.ts`): a handoff or staff reply is `escalated`; an appointment request `booked`; a lead row `lead` (not `conversation.lead_captured`, which a pre-chat email sets); a model "escalated" without a handoff is `unresolved` (sent elsewhere); a last AI reply that was a refusal, or a follow-up still owed, turns `resolved` into `unresolved`.
- AI resolution rate = conversations started in the period whose outcome is `resolved`, with no handoff or staff reply (checked again at report time), sentiment not negative, no thumbs-down on the conversation or on any of its replies (`message_feedback`), and no later conversation of the same contact (else visitor) within 7 days with the same analysed topic or intent; divided by the analysed conversations that finished (every outcome but `ongoing`) and are settled.
- Settled means quiet for 7 days: only then is the "came back" check complete. A finished conversation still inside that window is reported as `pending` and counted neither as resolved nor in the denominator, so a recent period (the 7-day view especially) shows mostly pending until its window passes. This keeps the rate from being flattered by returns that have not happened yet. Lead and booked count as outcomes, not as resolutions.
- Accuracy is tracked on a hand-labelled Arabic and English sample (`docs/fixtures/conversation-outcome-v1.json`, 120 conversations). CI scores it with a keyword fake model (no paid API); `pnpm --filter @workspace/api eval:outcome` scores the live utility model.

## Consequences

- The rate is computed at read time, so a later staff reply, rating or return lowers it without re-analysis.
- Conversations analysed before this change have no outcome and are not counted (no backfill, as for #477).
- The 7-day return window and topic/intent matching are heuristics; cause labels were left out until there is real traffic.
