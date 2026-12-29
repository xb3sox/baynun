# WhatsApp Business — Meta app-review submission package (ISSUE-030)

Purpose: Meta app-review package for WhatsApp. Last reviewed: 2026-12-15.

> Ported from the legacy app (`archive/legacy-v1`, issue #78). File paths, Prisma models and issue numbers below refer to that codebase; map them to the current packages before acting on them.

**Status: READY TO FILE, NOT SUBMITTED** — filing requires Meta Business
Manager access (a business portfolio + a WhatsApp Business Account), which
does not exist in this environment. Everything Meta asks for at submission
time is prepared below so approval is the only remaining step. This document
is the single source the operator follows when the credentials arrive.

## 1. Pre-submission checklist (operator, in order)

1. Create/verify the **Meta Business Portfolio** (business name, address,
   contact email — legal entity details).
2. Create the **app** (type: Business) and add the WhatsApp product.
3. Add a **WhatsApp Business Account (WABA)** and a **production phone
   number** (must not be registered in the WhatsApp consumer app).
4. Complete **Business Verification** (documents; required for production
   messaging) — the longest external lead-time item.
5. Set the webhook URL (below) + verify token, subscribe to the `messages`
   webhook field.
6. File the app review with the permissions (§3) + demo video (§4).

## 2. Webhook configuration (what Meta's dashboard asks for)

| Field          | Value                                              | Notes                                                                                                                                                                                                                                      |
| -------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Callback URL   | `https://<production-domain>/api/whatsapp/webhook` | One route for every workspace (`packages/api/src/modules/whatsapp/webhook.ts`): HMAC `x-hub-signature-256` over the raw bytes, 401 on a missing or wrong signature, 1 MB payload limit. Tenant routing by the payload's `phone_number_id`. |
| Verify token   | shown once in **Channels → WhatsApp → Connect**    | Generated per connection; only its SHA-256 is stored (`channel_connection.verify_token_hash`). Answers the GET handshake (`hub.challenge` echo) on the same route.                                                                         |
| App secret     | entered in the same Connect form                   | Stored per connection, encrypted (`channel_connection.app_secret_encrypted`, like the access token) with `SECRETS_ENCRYPTION_KEY`. Signs `x-hub-signature-256`. There are no `WHATSAPP_*` env variables.                                   |
| Webhook fields | `messages`                                         | Inbound message + status events; tenant routing via the promoted `phoneNumberId` column                                                                                                                                                    |

## 3. Permissions list + justifications (as entered in the review form)

| Permission                     | Why we need it (review-form text)                                                                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `whatsapp_business_messaging`  | Send and receive WhatsApp business messages between the subscribing business's AI agents and the business's own customers (support + sales conversations initiated by the customer). |
| `whatsapp_business_management` | Read the subscribed phone-number quality status and message-template approval state so the business dashboard can show the true connection state.                                    |
| `business_management`          | Associate the WhatsApp Business Account with the subscribing business's Meta Business Portfolio during onboarding.                                                                   |

Out of scope in the review: no ad payloads, no marketing blasts to
cold numbers — outbound is reply-driven inside the customer-service window;
templates beyond that window are §5 of `whatsapp-templates.md`.

## 4. Demo-video script (screen recording, 2–3 min, English or Arabic)

1. **(0:00–0:20) Problem** — "Baynun AI gives Saudi businesses an AI customer
   service agent. This demo shows the WhatsApp channel: a real customer
   message flowing into the business inbox and the agent's reply."
2. **(0:20–0:50) Connect** — In the Baynun dashboard, open **Channels →
   WhatsApp**, enter the business phone number, connect. Show the
   _pending approval_ state (honest status — the number awaits Meta's
   quality check).
3. **(0:50–1:40) Inbound → agent reply** — Customer (test number) sends
   "السلام عليكم، أبغى أستفسر عن الأسعار". Show the message arriving in
   the unified inbox, the AI agent replying with pricing info from the
   business's knowledge base, conversation tagged and archived.
4. **(1:40–2:10) Human handoff** — Customer asks for a human; the agent
   escalates — notification fires, a team member joins the thread from the
   inbox, replies (shown as sent from the business number).
5. **(2:10–2:40) Guardrails** — Show the settings: disconnect switch, rate
   limits, and that the simulator is clearly marked non-production and is
   hard-refused by the API when live credentials are configured.
6. **(2:40–end) Close** — "Businesses control everything from this
   dashboard; messages are the business's own customer conversations. No
   marketing messages are sent without an active customer thread."

## 5. Privacy policy URL

- Marketing privacy page: `https://<production-domain>/docs/privacy-and-data`
  (route live; content currently marked DRAFT pending legal review —
  ISSUE-029/D45. The URL is stable; the copy un-drafts in place when
  sign-off lands, so the review submission can reference it.)

## 6. Post-approval verification (the recorded blocked step)

Once approved with a test number, run and record (issue execution record):

1. Inbound E2E: real device → webhook → inbox (signed payload accepted).
2. Agent reply → delivery receipt status event (`messages` field).
3. Template send outside the 24h window with an approved template.
4. Failure modes: tampered signature → 401; simulate attempt → 403
   (gate live).

## Status

BLOCKED (external): Meta Business Manager + WABA + production number +
business verification absent in this environment. Code-side package is
complete: webhook contract verified, simulate gate live, templates
enumerated, UI truth shipped. Never faked.
