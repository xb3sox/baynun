# Data map — personal-data stores, retention, deletion paths (ISSUE-029, D45)

> Ported from the legacy app (`archive/legacy-v1`, issue #78). File paths, Prisma models and issue numbers below refer to that codebase; map them to the current packages before acting on them.

**Status:** evidence pack assembled 2026-11-29. Legal sign-off is **pending** —
privacy/terms dialogs stay DRAFT and the DPA template is deferred (recorded in
D45). This document is the checklist every export/delete/retention claim
references: if a store is not mapped here, its deletion story is unproven.

Scope law: the map generalizes `src/lib/server/retention.ts`'s entity-class
list (what the authors already treat as personal data) to **every** store —
Prisma models, file locations, backups, and secrets. Enforcement mechanism is
the existing 6h idempotent sweep (single-flight, multi-instance safe — do not
regress); per-org cutoff = `Organization.dataRetentionDays` (90 | 180 | 365,
default 180, tenant-configurable in org settings).

## 0. Current implementation (Drizzle, issue #76)

What is built today. Sections 1–7 below are the legacy contract this one is
measured against.

### Workspace export — `POST /api/organizations/:id/privacy/export`

- Owners only, as issue #76 specifies (verified email; the workspace 2FA
  policy applies): the file holds every contact, message, lead and member
  email. 5 exports per workspace per hour. Audited as
  `workspace.data_exported` (row counts and truncated section names only, no
  row content).
- One JSON file (`baynun-workspace-export-v1`), read in one repeatable-read
  snapshot, served `no-store` as a download.
- Every section lists its columns (allowlist), so a new column is never
  exported by accident. Sections (cap, newest first): workspace, members
  (name, email, role; 1000), invitations (1000), agents (500), agent versions
  (500), knowledge sources (metadata only, no chunks or vectors; 5000),
  contacts (with custom-field values and `email_trusted`; 5000), contact
  custom-field definitions (500), contact notes (10000), saved contact
  segments (1000), conversations (1000), messages of the exported
  conversations (10000), message translations of those conversations
  (10000), conversation analysis of those conversations (sentiment, intent,
  topic, outcome, extracted fields; 1000), attachment metadata of those
  conversations (5000), message feedback (5000), helpdesk tickets (provider
  and external ticket id; 1000), missions (500) and mission contacts (with
  pending drafts; 10000), WhatsApp campaigns (500) and campaign recipients
  (10000), leads (5000), appointment requests (5000), WhatsApp opt-outs
  (5000), Telegram / Messenger / Instagram opt-outs (5000), unanswered
  questions (2000), notifications (2000), AI usage events (1000), audit
  events (500, without chain hashes).
- A capped section is `true` in `truncated`, and the caps are in `limits`.
- Never exported: password hashes and auth tables (`account`, `session`,
  `two_factor`, `passkey`, `verification`), `api_key`, `webhook_endpoint`
  (signing secret), `channel_connection` (provider tokens), `email_channel`
  (inbound token hash), `helpdesk_connection` (credentials), Telegram and
  Meta channel tokens, `workspace_secret`, `organization.metadata`,
  invitation ids (the accept-link key), storage object keys, embedding
  vectors. Not exported yet: tool invocations (they can hold third-party API
  output), labels and canned responses (business content), billing and tax
  records (billing pages), attachment files.

### Conversation retention

- `organization.conversation_retention_days`: new workspaces start at 90
  (#1173); 180 and 365 are longer windows and `null` keeps conversations while
  the workspace is active. Workspaces older than migration 0119 kept the value
  they had. Read by any member at
  `GET /api/organizations/:id/privacy/retention`; changed by the owner only
  (`PUT`, audited as `workspace.retention_updated`). Changing the default is an
  owner and legal decision (the policy text changes with it).
- The worker sweep (`runRetentionSweepLoop`, hourly, 100 per pass, a full
  batch runs the next pass at once, SKIP LOCKED so replicas can share it;
  conversations held by a contact erase or merge, or of a workspace being
  deleted (#1237), are left out until the next hour while the run goes on
  with the others)
  deletes a conversation once every activity is older than the window: its
  last message time, each message and attachment, and each appointment
  change. A pending outbound message or an upcoming appointment keeps it.
  A chat merged into another one is deleted only once that chat's own
  activity is older than the window too, because the main chat still shows it
  (#1179). A main chat is never kept for the chats merged into it.
- Stored attachment files are deleted first; a thread is deleted only once
  all its files are gone, so a storage failure leaves it for the next pass.
  Messages, attachment rows, feedback, labels, Chatwoot links and appointment
  requests cascade. Leads, tool invocations and unanswered questions keep
  their row with the conversation link cleared; the contact's id
  (`contact_id`, an opaque id) is written on them and on the notifications
  and outbound webhook events about the thread first, so a later contact
  erase finds them (#1027). Deleting an agent does the same. Each pass that
  deletes
  writes `conversation.retention_deleted` (a count) to the audit log.
- Home and the assistant compare with an earlier period only when none of it
  was past the window then or now: `getChatsKeptFrom` reads the earlier
  settings from the audit log (#1221).
- Not swept yet: contacts, leads, notifications, usage events. A versioned
  bucket keeps old object versions after a delete; keep versioning off or
  add a lifecycle rule for `workspaces/*/conversations/`.

### Usage kept after a delete (issue #1026)

- A deleted conversation (retention sweep, contact erase, agent delete)
  leaves one `deleted_usage` row per month the AI replied in: workspace,
  UTC month, 0 or 1 conversations, credits. No text, no contact,
  conversation, visitor or agent id, no exact time, so it is not personal
  data: erase and retention leave it, and it is not in the export.
- AI usage events (`ai_cost_event`) hold model, tokens and cost only. They
  outlive the agent, without its id.
- Its charged WhatsApp template messages leave one `deleted_template_send`
  row per UTC month and template category: workspace, month, category, count
  (issue #1101). No text, template name, number, contact or conversation id,
  so the same rules apply.
- All of these go with the workspace.

### Phone calls (issues #526, #529)

- Transcript: each caller utterance and agent reply is a message of the
  call's inbox thread (`voice` channel), so export, retention and erase
  treat it like any other conversation.
- Recording: off by default; an admin turns it on per number
  (`voice_number.record_calls`, `PATCH …/channels/voice/numbers/:id`,
  audited as `voice.recording_updated`). Callers hear a recording notice in
  full before the recorder starts. The audio is one attachment of the
  call's "call ended" event under
  `workspaces/<ws>/conversations/<conv>/recordings/` (audited as
  `voice.call_recorded`), so the retention sweep, contact erase and
  workspace erase delete it with the thread. The final PDPL position for
  call audio is recorded in #481.

### Erase

- Contact erase — `POST /api/organizations/:id/privacy/contacts/:contactId/erase`
  (owners and admins, verified email, body `{ confirm: contactId }`):
  stored attachment files first, then the rows below in one transaction. The
  rows are the only record of the files, so this order never leaves a file
  nothing points to. A storage failure (502) or a failed transaction changes
  no row; files already deleted stay deleted and a retry finishes the erase.
  A repeat answers `alreadyErased`. Audited as `contact.erased` (counts only).
- Workspace erase — Better Auth `/organization/delete` (owners): every
  stored object under the workspace's prefixes, then `workspace.erased` and
  the organization row (every workspace-scoped table cascades). Audit,
  billing and tax records are kept. It waits for a contact erase or an agent
  delete already running there; one that starts later is refused (409,
  #1265).

#### What a contact erase covers (#1027)

A row is the contact's when it is linked to the contact, or to one of their
conversations, leads or bookings. A row left with **no** link (its chat was
deleted) is theirs when its text holds the contact's own verified phone or
email (the phone on the contact, or its trusted email) as a whole value:
`+966512345678` is not found in `+9665123456789`. Details a visitor only
typed never count: they may be a stranger's. A Saudi number counts when it is
written with `0`, `966`, `+966` or `00966` in front, or when it is the whole
value of a phone field (`"phone": 512345678`, a phone column): in
`orders/512345678` the same digits are an order number. Only the contact's own
workspace is searched.

| Table                         | What happens                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `contact`                     | deleted; notes, memory, opt-outs, mission and campaign rows cascade                                  |
| `conversation`                | deleted; messages, attachments, translations, feedback, analysis, labels and links cascade           |
| `lead`, `appointment_request` | deleted                                                                                              |
| `notification`                | deleted                                                                                              |
| `tool_invocation`             | deleted (arguments, result, error)                                                                   |
| `outbox_event`                | deleted: the bodies of outbound webhooks, delivered or not                                           |
| `unresolved_inquiry`          | deleted when the contact asked it last (the stored sample is theirs)                                 |
| `contact_segment`             | deleted when its name or filter holds their phone or email, or its search term is exactly their name |
| `salla_store_event`           | deleted by their verified phone or email                                                             |
| `abandoned_cart`              | phone, name and cart link blanked; a waiting reminder is cancelled, totals stay                      |
| `voice_call`                  | the customer's number becomes `erased`; duration and cost stay                                       |

Kept on purpose:

| Store                                     | Why                                                                                                                                                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audit_event`                             | append-only record; it holds ids and counts, never the contact's name, phone, email or words. `lead.captured` events written by the widget before #1027 also hold the visitor's IP address and browser, and stay |
| `data_source`, `document_chunk`           | knowledge the store published, including a question staff answered as a Q&A                                                                                                                                      |
| Staff-written settings, templates, macros | the store's own content                                                                                                                                                                                          |
| Another contact's chat, tool call or lead | that person's data, even when it mentions this contact                                                                                                                                                           |
| Baynun billing, tax and account records   | they concern the store and its staff, not its customers                                                                                                                                                          |
| `webhook_delivery`, `rate_limit_bucket`   | no contact text: a delivery id with a hash of the body; IP addresses and ids for minutes                                                                                                                         |

- Team changes in `audit_event` (`team.*`, #1076) hold the member's user id
  and role, never the email address an invitation went to.
- A workspace sees a fixed list of fields of its audit log, on the page, in the
  API and in its export (`audit/log.ts`): never the IP address, user agent,
  details or who at Baynun acted. Baynun's admins read the full entries.
- Opt-outs (`whatsapp_opt_out`, `channel_opt_out`, `voice_opt_out`) are not
  kept: they hold only ids and go with the contact. If the person writes
  again they are a new contact without the earlier opt-out.
- Merged contacts (#1095): a merge moves the opt-outs of every channel, the
  chats, leads, bookings, calls, notes, memory and the log of event templates
  (a repeated store event sends nothing) to the kept contact, with the widget
  or hosted-page chats and form leads of the merged visitor that no contact
  claimed, so erasing the kept contact covers them. When a third contact
  shares that browser, those stay unclaimed: they may be theirs, and erasing
  the kept contact does not cover them. Where both
  had consent for the same number, bot or Page, an opt-out wins. A chat the
  same browser starts after the merge is linked only when the kept contact had
  no chat identity of its own. When it had one, a Telegram, Messenger or
  Instagram person is recognised only by their merged chat: once retention
  deletes it, or on another bot, they are a new contact without the opt-out.
  Mission rows move too: a mission that had both contacts keeps one row. A
  decline (or a skip for one) wins, then any other end, then a follow-up still
  open, then any other skip. One follow-up goes on per number, bot or Page,
  and a reply not judged yet in any of the person's chats there is judged
  before the next message, also when it came after its mission ended (#1120).
  WhatsApp campaign places move too (#1123): a campaign that had both keeps one
  row, a sent one first, then one still to send, so nobody gets it twice.
  Call-campaign rows of the merged contact are deleted.
- Inbound webhook bodies are never stored, so there is nothing to erase.
- Work in flight: a message, tool call, question or reply event of an erased
  conversation waits for the erase, then stores nothing. An inbound message
  that arrives after the erase makes a new contact with only that message, and
  a store order or cart event that arrives later stores its phone again. A
  webhook delivery already being sent can still reach the store's endpoint.
- Not found: a chat that retention deleted before its visitor left any
  details or became a contact has no owner, so what it left behind is found
  only by a phone or email in the text. In rows with no link, a number of
  another country than Saudi Arabia is matched only with its country code.
- Kept when unsure: an order, cart, call, lead or other row with no link to
  the contact stays when only a phone or email the visitor typed (a lead's
  details, an untrusted email) connects it to them, and so does a segment
  that only has their name inside its own name. Staff can save the
  phone or email on the contact before the erase: it then counts as verified.
- Not found either: rows whose chat was deleted before migration 0117 have no
  contact id, so only a phone or email in their text finds them. A contact
  erased before #1027 answers `alreadyErased`; its leftovers are not searched
  again.
- `packages/api/src/test/privacy-erase-leftovers.test.ts` scans every text
  and JSON column of every table after an erase, and fails when a new table
  is not classified, or a new text column in a table said to hold only ids or
  blanked by an erase is not listed.

### Settings screen and legal text

- Settings → Data & privacy (`/dashboard/:slug/settings/privacy`): export
  download and retention window (owner only; a shorter window asks for
  confirmation and says what is deleted); any member sees the current
  window. Contact erase sits in the inbox contact panel (owners and admins,
  typed confirmation). Workspace erase stays on the Workspace settings page.
- Privacy policy and DPA drafts (ar + en) name the export, contact erase
  and the 90 / 180 / 365-day windows; they stay drafts pending legal review.

Legend — **Export**: `✅` in `/api/data/export` payload · `cascade` deleted with
the org but not exported (non-PII or secret) · `—` not applicable.
**Retention**: `sweep` = purged past the org cutoff by `retention.ts` ·
`global` = global hygiene sweep (independent of org settings) · `tenant` =
kept for the life of the tenant · `session` = bounded by its own expiry.
`agreement_acceptance` (who accepted which agreement version, and when) is
kept until the account is deleted.

## 1. Prisma stores (27 models, plus the #480 contact tables)

| Model                           | Personal data                                            | Purpose                                  | Retention                                                 | Deletion path                                                                          | Export                                               |
| ------------------------------- | -------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `User`                          | email, name, passwordHash, locale, totpSecret            | account identity & auth                  | tenant                                                    | account removal (platform op); org delete leaves users (they may belong to other orgs) | ✅ via memberships (name/email; hash never exported) |
| `EmailToken`                    | hashed action token                                      | verify/reset                             | global (expired)                                          | sweep: `deleteMany(expiresAt < now)`                                                   | —                                                    |
| `Session`                       | session token hash                                       | cookie-only auth (D30)                   | global (expired) + session expiry                         | sweep: `deleteMany(expiresAt < now)`; revoked on delete-all via logout-all flows       | —                                                    |
| `Organization`                  | name, slug, billing refs, `dataRetentionDays`            | tenant root                              | tenant                                                    | `delete-all` route (typed confirmation + password re-auth)                             | ✅                                                   |
| `Membership`                    | role, user link                                          | team access                              | tenant                                                    | cascade on org delete; revoke route                                                    | ✅                                                   |
| `Invite`                        | email, role, status                                      | team onboarding                          | global (PENDING past 7-day expiry)                        | sweep: `deleteMany(status PENDING, expiresAt < now)`                                   | ✅                                                   |
| `Agent`                         | name, prompts, config                                    | product config                           | tenant                                                    | cascade on org delete                                                                  | ✅                                                   |
| `AgentVersion`                  | published prompt snapshots                               | version history                          | tenant                                                    | cascade (via agent) on org delete                                                      | ✅ (cap 500, declared)                               |
| `KnowledgeSource`               | title, location (object key / URL)                       | ingestion input                          | tenant                                                    | cascade on org delete + **stored-object purge (D45 fix)**                              | ✅ (with chunks)                                     |
| `KnowledgeChunk`                | embedded text content                                    | RAG retrieval                            | tenant                                                    | cascade (via source)                                                                   | ✅ (via source)                                      |
| `Contact`                       | name, phone, email, visitorId, custom fields             | end-customer identity                    | sweep (per-org cutoff)                                    | sweep + cascade on org delete                                                          | ✅                                                   |
| `contact_note` (#480)           | note text, author link                                   | team notes on a contact                  | sweep (via contact)                                       | cascade (via contact, composite FK)                                                    | ✅ (cap 10000, declared)                             |
| `contact_memory` (#603)         | model-written reflection (what happened, why, next step) | recognise a returning identified contact | sweep (via conversation)                                  | cascade (via contact and conversation, composite FKs)                                  | ✅ (cap 10000, declared)                             |
| `contact_field` (#480)          | field labels and choices                                 | custom-field schema                      | tenant                                                    | cascade on org delete                                                                  | ✅ (cap 500, declared)                               |
| `contact_segment` (#480)        | saved filter (may hold a search term)                    | saved contact lists                      | tenant                                                    | cascade on org delete; contact erase drops segments naming the subject                 | ✅ (cap 1000, declared)                              |
| `Conversation`                  | transcript metadata, visitor linkage                     | service record                           | sweep (per-org cutoff)                                    | sweep + cascade                                                                        | ✅ (cap 1000, declared)                              |
| `Message`                       | message content                                          | transcript                               | sweep (via conversation)                                  | cascade (via conversation)                                                             | ✅ (500/conv, declared)                              |
| `CannedResponse`                | team-authored text                                       | productivity                             | tenant                                                    | cascade on org delete                                                                  | cascade (business content, not customer PII)         |
| `Label` / `ConversationLabel`   | tag names                                                | organization                             | tenant                                                    | cascade                                                                                | cascade (business content)                           |
| `custom_status` (#518)          | status names                                             | inbox workflow                           | tenant                                                    | cascade on org delete; deleting one clears it from conversations                       | cascade (business content)                           |
| `Lead`                          | name, phone, email, notes                                | sales pipeline                           | sweep (per-org cutoff)                                    | sweep + cascade                                                                        | ✅ (cap 5000, declared)                              |
| `AppointmentRequest`            | name, contact, slot                                      | booking                                  | sweep (per-org cutoff)                                    | sweep + cascade                                                                        | ✅ (cap 5000, declared)                              |
| `UsageRecord`                   | metering events                                          | billing                                  | sweep (per-org cutoff — aggregates are monthly)           | sweep + cascade                                                                        | ✅ (cap 1000, declared)                              |
| `AnalyticsEvent`                | per-turn analytics                                       | product analytics                        | sweep (per-org cutoff)                                    | sweep + cascade                                                                        | ✅ (cap 2000, declared)                              |
| `AuditEvent`                    | actor actions                                            | compliance record                        | **tenant** (deliberate — kept for the life of the tenant) | cascade on org delete                                                                  | ✅ (cap 500, declared)                               |
| `ApiKey`                        | hashed API keys                                          | programmatic access                      | tenant                                                    | cascade on org delete                                                                  | cascade (**secret — never exported**)                |
| `WebhookEndpoint`               | URLs, signing secrets                                    | integrations                             | tenant                                                    | cascade on org delete                                                                  | cascade (**secret — never exported**)                |
| `Notification`                  | **contact PII in titles** (lead name/phone)              | escalation inbox                         | sweep (per-org cutoff — r2)                               | sweep + cascade                                                                        | ✅ (cap 2000, declared — **D45 fix: was missing**)   |
| `message_translation` (#516)    | translated message text                                  | inbox auto-translate                     | sweep (via conversation)                                  | cascade (via conversation / message)                                                   | ✅ (cap 10000, exported conversations)               |
| `conversation_analysis` (#500)  | sentiment, intent, topic, extracted fields               | inbox analytics                          | sweep (via conversation)                                  | cascade (via conversation, composite FK)                                               | ✅ (cap 1000, exported conversations)                |
| `helpdesk_ticket` (#524)        | external ticket id                                       | helpdesk handoff                         | sweep (via conversation)                                  | cascade (via conversation)                                                             | ✅ (cap 1000, declared)                              |
| `helpdesk_connection` (#524)    | account id, encrypted credentials                        | helpdesk handoff                         | tenant                                                    | cascade on org delete                                                                  | cascade (**secret — never exported**)                |
| `mission` (#533, #648)          | goal, opening text, template parameters                  | outbound follow-ups                      | tenant                                                    | cascade on org delete                                                                  | ✅ (cap 500, declared)                               |
| `mission_contact` (#533)        | contact link, outcome, pending draft text                | outbound follow-ups                      | tenant                                                    | cascade (via contact, composite FK) and org delete                                     | ✅ (cap 10000, declared)                             |
| `whatsapp_campaign` (#558)      | template name and parameters                             | template campaigns                       | tenant                                                    | cascade on org delete                                                                  | ✅ (cap 500, declared)                               |
| `whatsapp_campaign_recipient`   | contact link, send / reply times                         | template campaigns                       | tenant                                                    | cascade (via contact, composite FK) and org delete                                     | ✅ (cap 10000, declared)                             |
| `channel_opt_out` (#648)        | contact link, STOP keyword                               | Telegram / Meta consent                  | tenant                                                    | cascade (via contact) and org delete                                                   | ✅ (cap 5000, declared)                              |
| `voice_campaign` (#530)         | goal, opening text, calling hours                        | outbound calls                           | tenant                                                    | cascade on org delete                                                                  | — (not exported yet, as `voice_call`)                |
| `voice_campaign_contact` (#530) | contact link, phone, call result                         | outbound calls                           | tenant                                                    | cascade (via contact, composite FK) and org delete                                     | — (not exported yet, as `voice_call`)                |
| `voice_opt_out` (#530)          | contact link, call consent                               | call consent                             | tenant                                                    | cascade (via contact, composite FK) and org delete                                     | — (not exported yet, as `voice_call`)                |
| `Job`                           | task payload refs                                        | async processing                         | global (done/dead pruned)                                 | sweep: `deleteMany(done/dead past window)`                                             | —                                                    |
| `OutboxEvent`                   | delivery payload refs                                    | reliable delivery                        | global (pruned)                                           | sweep: `deleteMany(delivered past window)`                                             | —                                                    |
| `ChannelConnection`             | provider tokens                                          | WhatsApp/email channels                  | tenant                                                    | cascade on org delete                                                                  | cascade (**secret — never exported**)                |

## 2. File & backup stores (outside the DB)

| Store                                            | Contents                                                         | Retention                                                | Deletion path                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data/storage/` (local backend, D42)             | raw uploaded knowledge files (`knowledge/{orgId}/…` object keys) | until source deletion                                    | single-source DELETE removes the object (best-effort, idempotent); **org delete-all now purges all FILE-source objects too (D45 fix — was orphaned)**                                                                                                                                              |
| S3-compatible bucket (when `STORAGE_BACKEND=s3`) | same object keys                                                 | same                                                     | same interface (`storage.delete`), idempotent by contract                                                                                                                                                                                                                                          |
| `backups/` bundles (D22)                         | full DB snapshot + `.env` secrets + manifest                     | newest `BACKUP_KEEP=7` bundles (6h cadence ≈ 42h window) | rotation by `scripts/backup.sh`; **restore-then-purge**: a restore lands at the last bundle, so destructively deleted data can reappear after a restore — the operator MUST re-run delete-all (or the sweep re-purges past-cutoff rows). Documented in `docs/RUNBOOKS.md` §BACKUP_RESTORE_RUNBOOK. |
| `.env` / secrets bundle                          | auth secret, provider keys                                       | deployment lifetime                                      | rotation; bundled with backups (restore law: D19/D22)                                                                                                                                                                                                                                              |
| Application logs (stdout)                        | request logs, no transcript bodies                               | infrastructure-managed                                   | out of sandbox scope                                                                                                                                                                                                                                                                               |

## 3. Export contract (`/api/data/export`)

- Full JSON of the org's data (PDPL data-subject workflow) — every ✅ class
  above, **including playground threads and notifications** (a subject's right
  to their own data outranks the live-ops view exclusions).
- Truncation caps are **declared in the payload** (`truncated` block) — never
  silent; a data-subject request is answered completely or the gap is named.
- Secrets never ride the export: password hashes, API keys, webhook signing
  secrets, channel provider tokens.
- Audited: `DATA_EXPORT` event per call; rate-limited (5/hour per org).
- Contacts (#480): the export carries `contact.custom_fields`,
  `contact.email_trusted`, every `contact_note` and `contact_segment`, and the
  custom-field definitions (`contact_field`) so the values can be read.

## 4. Delete contract (`/api/data/delete-all`)

- Guard: OWNER + typed org-name confirmation + **password re-auth** (a stolen
  session alone can never wipe an org).
- DB: `organization.delete` cascades every org-linked model (schema
  `onDelete: Cascade` on all orgId relations).
- Files: FILE-source object keys are collected **before** the cascade and
  purged **after** it (DB-first, best-effort — a storage hiccup never keeps a
  deleted org alive; orphans are idempotent to remove on retry). D45 fix.
- Backups: covered by restore-then-purge (§2) — deleted data persists only in
  the ≤42h bundle window, then rotates out.
- Audited: `DATA_DELETE` event with the acting user's email (attributable).
- Contacts (#480): erasing a data subject (#487) deletes their `contact` row;
  `contact_note` cascades through the composite foreign key, merged
  duplicates are already folded into the surviving contact, and saved
  segments whose search term or a condition value holds the subject's name,
  phone or email are deleted.

## 5. Retention defaults (customer-facing)

- Default **90 days** (`conversationRetentionDays`), selectable 90 / 180 / 365 in org
  settings; the UI promise ("automatic deletion") is enforced by the 6h sweep.
- Swept per-org past the cutoff: conversations (+messages), contacts, leads,
  appointment requests, usage records, notifications, analytics events.
- Deliberately NOT swept: `AuditEvent` (compliance record), knowledge sources
  and chunks (business content, not customer PII — D42), org/user/membership
  rows (tenant lifetime).
- Global hygiene (independent of org settings): expired email tokens and
  sessions, PENDING invites past 7 days, done/dead jobs, delivered outbox
  events.

## 6. Evidence index

- Regression pins: `tests/integration/data-privacy.test.ts` (export carries
  notifications + declared caps; delete-all cascades rows AND purges stored
  objects; wrong-password refusal intact) · `tests/integration/retention.test.ts`
  (sweep semantics) · `tests/unit/mission-compute.test.ts` (state pins).
- Live round-trip (sandbox, demo org): see the ISSUE-029 execution record.
- Backup drill: `docs/RUNBOOKS.md` §BACKUP_RESTORE_RUNBOOK (2026-11-12, 9ms
  restore, RPO 6h).

## 7. Legal status (honest blocks — D45)

- Privacy/Terms dialogs: **DRAFT** (marketing dict AR+EN) — no legal sign-off
  exists in this environment; un-drafting without it is forbidden (hard gate).
- DPA template for business customers: **deferred** — blocked on the same
  legal review; rationale recorded in D45.
