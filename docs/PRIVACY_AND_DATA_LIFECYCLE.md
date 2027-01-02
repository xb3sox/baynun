# Baynun — Privacy, Data Classification & Retention Policy

Purpose: data classes, retention and deletion policy. Last reviewed: 2026-12-23.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Frameworks:** GDPR, Saudi Personal Data Protection Law (PDPL) Readiness  
**Status:** Approved for Phase 0 Review

---

> [!NOTE]
> **Legal Readiness Notice**  
> This document establishes internal technical architectures for data privacy, isolation, retention, and deletion. Formal legal compliance certification (GDPR, Saudi PDPL, SOC 2, HIPAA) requires external legal counsel and certified audit review.

---

## 0. Company and provider fact sheet (#130)

Facts supplied by the owner on 2026-12-20. No secrets. Legal choices (governing law, court venue, tax wording) are open for counsel (#118).

| Fact                    | Value                                                                        |
| :---------------------- | :--------------------------------------------------------------------------- |
| Contracting company     | brngt, LLC (Delaware limited liability company, formed through Stripe Atlas) |
| Company address         | 651 N Broad St, Suite 201, Middletown, DE 19709, United States               |
| Product and domain      | Baynun · بَيْنُون, baynun.com                                                |
| Saudi CR / VAT number   | None yet; not required for the invite-only beta                              |
| EIN                     | Held by the company; not published                                           |
| Support and billing     | support@baynun.com                                                           |
| Privacy requests        | privacy@baynun.com                                                           |
| Security reports        | security@baynun.com                                                          |
| Data protection officer | Not appointed; whether one is required is a question for counsel             |

| Provider | Purpose                    | Region        | Contract status                            |
| :------- | :------------------------- | :------------ | :----------------------------------------- |
| Stripe   | Subscription payments      | United States | Account live; DPA to be confirmed          |
| Resend   | Account and service emails | United States | Domain not set up yet; DPA to be confirmed |
| Sentry   | Error monitoring           | United States | DPA to be confirmed                        |
| PostHog  | Product analytics          | EU            | DPA to be confirmed                        |

Hosting, AI providers and Meta are listed on the public sub-processors page (`packages/cms/src/collections/legal/content/sub-processors/`).

---

## 1. Data Classification Scheme

| Sensitivity Level  | Data Categories                                          | Storage Location           | Encryption at Rest          | Retention Default                                                                                         |
| :----------------- | :------------------------------------------------------- | :------------------------- | :-------------------------- | :-------------------------------------------------------------------------------------------------------- |
| **Public**         | Marketing copy, public documentation, widget bundle      | CDN / S3 Public            | Standard AES-256            | Indefinite                                                                                                |
| **Internal**       | Agent configurations, source metadata, model metrics     | PostgreSQL                 | AWS KMS / AES-256           | Lifetime of tenant                                                                                        |
| **Confidential**   | Uploaded documents, chunk text, vector embeddings        | S3 / PostgreSQL (pgvector) | AES-256 / SSE-S3            | Until the workspace deletes them                                                                          |
| **Personal / PII** | Visitor IP, email, names, phone numbers, chat logs       | PostgreSQL / Chatwoot      | Field-level / DB Encryption | Conversations: 90 days without activity in new workspaces; an owner can set 180 or 365 days, or keep them |
| **Restricted**     | External API credentials, webhook secrets, auth passkeys | PostgreSQL                 | Sealed Vault / AES-256-GCM  | Active duration                                                                                           |

---

## 2. Personal Data Inventory & Lawful Processing

| Data Element             | Role                  | Lawful Basis (GDPR / PDPL)    | Purpose                                                                           |
| :----------------------- | :-------------------- | :---------------------------- | :-------------------------------------------------------------------------------- |
| **Visitor Email & Name** | Contact / Lead        | Consent / Contract Execution  | Providing customer support, follow-up resolution                                  |
| **Visitor IP Address**   | Security Identifier   | Legitimate Interest           | Rate limiting, abuse prevention, fraud defense                                    |
| **Chat Transcripts**     | Customer Conversation | Legitimate Interest / Consent | Answering inquiries, training agent grounding                                     |
| **Operator Credentials** | Admin Identity        | Contractual Obligation        | Workspace access control and authentication                                       |
| **Operator Language**    | Account Preference    | Contractual Obligation        | Writing emails in the person's language (`user.locale`, deleted with the account) |

### 2.1 Product analytics and error reports

PostHog runs in the browser only after measurement consent. Every PostHog client, browser and server, shares the options and the `before_send` step in `packages/shared/src/telemetry/index.ts`:

- **Never sent:** message text, names, emails, page titles, console output, breadcrumbs, session recordings and automatic click capture.
- **People:** identified by user id only.
- **Addresses:** the hash and every query parameter except `utm_*` are removed. Demo, webhook and reset tokens in the path, and any long random id, become `[redacted]`.
- **Errors:** the type and stack are sent, the message is not (it can quote a failed query's values). Read the message in the server logs. The stack is cleaned of message lines too, and a database error keeps its five-character code. Worker errors keep their sanitized log message. A failed AI or email call adds the provider's name, the mail error code and the status number, never the address, prompt or key.
- **No remote control:** PostHog's remote settings, feature flags and scripts are not loaded, so a project setting cannot turn capture on.

---

## 3. Data Subject Rights & Lifecycle Management

### 3.1 Right to Erasure / Deletion Protocol

When a tenant or visitor requests account or data deletion:

1. **Transactional Data:** Cascade delete triggered via `DELETE FROM organization WHERE id = :workspace_id`.
2. **Storage Files:** Deleted before the rows, under three prefixes: `${workspace_id}/sources/`, `workspaces/${workspace_id}/` and `avatars/${workspace_id}/` (`packages/api/src/modules/privacy/storage.ts`). On Google Cloud, deleted files stay recoverable as old versions for about 30 days (`infra/gcp/main.tf`). **Kept:** billing and tax records, audit exports (`audit-exports/${workspace_id}/`, deleted by the worker 365 days after the export, `packages/api/src/modules/audit/retention.ts`) and, when an owner deletes the workspace, its audit rows, which can hold IP addresses.
3. **Vector Embeddings:** Stored in PostgreSQL (`document_chunk.embedding`, pgvector), so step 1's cascade deletes them in the same transaction. A dedicated vector store (Qdrant) is deferred ([ADR-004](decisions/ADR-004-vector-retrieval-hybrid-search.md)).
4. **Chatwoot Mirror:** Not purged by Baynun: delete the contacts and conversations in Chatwoot.
5. **Confirmation:** A `workspace.erased` or `contact.erased` audit event records the deletion. There is no signed receipt.

### 3.2 Right to Data Portability / Export

- Workspace owners can download an export (`POST /api/organizations/:id/privacy/export`), up to 5 per hour per workspace.
- It is one JSON file returned in the response: agents, knowledge source metadata, contacts, conversations and other workspace records. It has no uploaded files, storage keys or secrets, and each section is capped and marked when truncated, for example 1,000 conversations and 10,000 messages (`WORKSPACE_EXPORT_LIMITS` in `packages/api/src/modules/privacy/export.ts`).

---

## 4. Model Provider & Subprocessor Data Governance

- **Zero Data Training Policy:** Enterprise model provider agreements (OpenAI, Anthropic, Google Cloud Vertex) configured with explicit zero-data-retention and zero-model-training guarantees.
- **Subprocessor Directory:**
  - AI Providers: OpenAI / Anthropic / Google (Gemini) / self-hosted model server
  - Storage: S3-compatible object storage
  - Helpdesk (when connected): Chatwoot / Zendesk / HubSpot / Freshdesk
  - Payment Gateway: Stripe
  - Full list with locations: the public sub-processors page (`packages/cms/src/collections/legal/content/sub-processors/`)
