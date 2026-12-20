# ADR-006: Human Support Escalation & Chatwoot Integration

## Status

Accepted (Subject to Phase 0 Human Review)

## Context & Purpose

When an AI agent cannot resolve a customer query, encounters an angry visitor, detects high-value lead intent, or when the visitor explicitly requests a live agent, the conversation must transition smoothly to human customer support agents without losing chat context. Chatwoot is selected as the primary customer engagement platform for human escalation.

## Current Repository Capability

TurboStarter Core does not include a helpdesk or escalation integration.

## Options Considered

1. **Option A: Build a custom human support live-chat dashboard inside Baynun.**
   - _Pros:_ Fully unified interface.
   - _Cons:_ Enormous scope bloat; reimplementing agent presence, typing indicators, omni-channel routing, ticket queues, mobile agent apps, and agent macros.
2. **Option B: Modify Chatwoot source code or build deep forks.**
   - _Pros:_ Custom backend logic inside Chatwoot.
   - _Cons:_ Destroys upgradeability, introduces high maintenance burden; prohibited by product requirements.
3. **Option C: Adapter-based Integration with Chatwoot Community Edition (Recommended).**
   - Connect via Chatwoot public REST API v1 and inbound Webhooks.
   - No modifications to Chatwoot core.
   - Isolated adapter in `@workspace/api/src/modules/escalation/chatwoot-adapter.ts`.

## Escalation Lifecycle & Protocol

1. **Trigger Condition:**
   - Intent detected ("speak to a representative", "agent", "human"), explicit escalation action triggered, sentiment threshold breached, or confidence score repeatedly below refusal threshold.
2. **Contact & Conversation Handover:**
   - Adapter checks if visitor exists in Chatwoot via email or session identifier. Creates or links Contact.
   - Creates a conversation in the assigned Chatwoot Inbox.
   - Posts recent conversation history as private internal notes so human agents have instant context.
   - Sets conversation status to `open` and marks Baynun conversation state as `escalated`.
3. **Live Syncing:**
   - When human support replies in Chatwoot, Chatwoot dispatches a signed webhook `message_created` (message_type: `outgoing`).
   - Baynun webhook receiver validates HMAC signature, deduplicates message ID, and streams the human agent's message directly to the customer's active widget session.
4. **Handoff Return / Resolution:**
   - When the human agent resolves the Chatwoot conversation, webhook `conversation_status_changed` (status: `resolved`) notifies Baynun, resetting the agent state to standard automated assistance.

## Security & Reliability Controls

- Inbound webhooks validated via shared secret token verification (`X-Chatwoot-Signature`).
- Idempotency keys stored in `webhook_deliveries` table to eliminate duplicate messages.
- Out-of-order message reconciliation using client timestamps and sequential sequence numbers.
- Bounded retries with exponential backoff on Chatwoot API rate limits.

## Evaluation

- **Compatibility:** Excellent. Works over standard HTTP webhooks and REST endpoints.
- **Maintenance Status:** Chatwoot CE is an actively maintained open-source help desk.
- **License:** MIT License (CE).
- **Cost & Operational Burden:** Self-hostable via Docker or usable via Chatwoot Cloud.
- **Replacement Path:** Abstracted behind `IEscalationProvider`. Can add adapters for Zendesk, Intercom, or Crisp without changing core agent routing.

## Decision & Recommendation

Adopt **Option C**: Build an internal Chatwoot adapter connecting via official REST API and signed webhooks.

## Required Approval

Human review required prior to Phase 1 implementation.
