# ADR-013: Inbound Email Authentication & Auto-Reply Egress Caps

## Status

Proposed (2026-12-08), issue #459

## Context

`POST /api/channels/email/inbound/:token` trusted the URL token as the only
proof that a mail provider delivered the email. Every admin of a workspace
sees that token, and self-service sign-up makes every user an admin. In
`auto` reply mode the AI reply goes to the posted `from` address from the
deployment-wide mail identity, so a forged post made Baynun a mail relay
(phishing, spam, a blocklisted sending domain for every customer).

## Decision

- **Provider signature, deployment key.** A delivery is accepted only when
  the deployment's inbound provider signed the exact request body, with a
  key no workspace admin holds:
  - a signing relay: header `X-Baynun-Signature: t=<unix seconds>,v1=<hex>`,
    the HMAC-SHA256 of `<t>.<raw body>` with `EMAIL_INBOUND_SIGNING_SECRET`
    (the outbound webhook format), 5 minute window;
  - SendGrid Inbound Parse with a signature security policy (ECDSA P-256,
    `X-Twilio-Email-Event-Webhook-Signature` / `-Timestamp`), checked with
    `EMAIL_INBOUND_SENDGRID_PUBLIC_KEY`, within SendGrid's 3 day retry window.
- **Fail closed.** No key configured: 503. Missing or wrong signature: 401.
  Either way nothing is stored, no AI turn runs and nothing is sent. The URL
  token still selects the inbox.
- **Egress caps.** Each `auto` reply takes one slot from four shared Postgres
  counters (`rate_limit_bucket`): per inbox 30/hour and 200/day, per
  workspace 60/hour and 500/day. Over a cap, or with the limiter store down,
  the reply stays a draft for staff approval; the customer email is kept.

## Consequences

- Workspace admins can no longer point their own provider account at the URL:
  the deployment operator runs the inbound provider (or a signing relay) and
  routes each inbox to its URL. The dashboard says so: the one-time URL view
  tells the admin to send it to the team that runs the service, and the inbox
  list (`inboundConfigured` on `GET .../inboxes`) warns when no inbound key is
  set, so refused deliveries are not silent.
- A real email with a spoofed `From` still arrives signed (any MTA accepts
  it). The caps bound that backscatter; requiring a provider SPF/DKIM pass
  before an auto reply is a possible follow-up.
- Replays are bounded by the windows and are no-ops anyway: a stored
  Message-ID is never stored or answered twice.
