# Baynun — Data Model & Schema Specification

Purpose: data model and schema conventions. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Database:** PostgreSQL 18  
**ORM:** Drizzle ORM 0.45.2  
**Status:** Approved for Phase 0 Review

---

## 1. Tenancy Model & Workspace Mapping

Every tenant-owned entity in Baynun links directly to TurboStarter Core's `organization` table (`packages/db/src/schema/auth.ts`) via a foreign key `workspace_id`:

```
organization (TurboStarter)
  ▲
  │ (1:N)
  ├── agent
  │     ├── agent_version
  │     ├── agent_release
  │     └── allowed_domain
  ├── data_source
  │     └── document_chunk
  ├── ingestion_job
  ├── conversation
  │     ├── message
  │     │     └── message_source
  │     ├── feedback
  │     └── lead
  ├── agent_api_key
  ├── audit_event
  └── ai_cost_event
```

### Tenancy Invariants & Query Joins

1. `workspace_id` is **never nullable** on primary tenant entities (`agent`, `data_source`, `conversation`, `lead`, `audit_event`, `ai_cost_event`).
2. Normalized child entities (`message`, `feedback`, `message_source`, `agent_version`, `agent_release`, `allowed_domain`, `ingestion_job`) enforce tenancy through their parent foreign key with `onDelete: "cascade"`. Application repositories MUST join the parent table (e.g. `innerJoin(conversation).where(eq(conversation.workspaceId, activeWorkspaceId))`) to enforce tenant boundaries before reading or mutating child rows.
3. Every database query in application code filters on `eq(table.workspaceId, activeWorkspaceId)`.
4. Composite indexes on `(workspace_id, id)` and foreign keys guarantee performant, scoped lookups.

---

## 2. Entity Definitions

### 2.1 Agent Domain (`packages/db/src/schema/agents.ts`)

#### `agent`

Core agent entity defining persona, branding, and lifecycle state.

| Column               | Type        | Constraints                             | Description                                   |
| :------------------- | :---------- | :-------------------------------------- | :-------------------------------------------- |
| `id`                 | `text`      | Primary Key (`$defaultFn(generateId)`)  | Unique agent ID (e.g. `agt_...`)              |
| `workspace_id`       | `text`      | NOT NULL, REFERENCES `organization(id)` | Tenant boundary                               |
| `name`               | `text`      | NOT NULL                                | Display name of the agent                     |
| `slug`               | `text`      | NOT NULL                                | URL-safe slug within workspace                |
| `description`        | `text`      | Nullable                                | Internal operator description                 |
| `status`             | `text`      | NOT NULL, DEFAULT `'draft'`             | Enum: `draft`, `active`, `paused`, `archived` |
| `current_release_id` | `text`      | Nullable                                | Active published release ID                   |
| `branding`           | `jsonb`     | Nullable                                | UI customization: colors, avatar, position    |
| `suggested_prompts`  | `jsonb`     | Nullable                                | Clickable starter questions (string array)    |
| `created_at`         | `timestamp` | NOT NULL, DEFAULT `now()`               | Creation timestamp                            |
| `updated_at`         | `timestamp` | NOT NULL, `$onUpdate(() => new Date())` | Last update timestamp                         |

_Indexes:_

- `uniqueIndex("agent_workspace_slug_idx").on(table.workspaceId, table.slug)`
- `index("agent_workspace_status_idx").on(table.workspaceId, table.status)`

#### `agent_version`

Immutable snapshot of agent configuration.

| Column           | Type        | Constraints                       | Description                                |
| :--------------- | :---------- | :-------------------------------- | :----------------------------------------- |
| `id`             | `text`      | Primary Key                       | Unique version ID (`agv_...`)              |
| `agent_id`       | `text`      | NOT NULL, REFERENCES `agent(id)`  | Parent agent                               |
| `version_number` | `integer`   | NOT NULL                          | Incremental version (1, 2, 3...)           |
| `system_prompt`  | `text`      | NOT NULL                          | Core system instructions                   |
| `model_provider` | `text`      | NOT NULL, DEFAULT `'openai'`      | Provider (`openai`, `anthropic`, `google`) |
| `model_name`     | `text`      | NOT NULL, DEFAULT `'gpt-4o-mini'` | Model identifier                           |
| `temperature`    | `real`      | NOT NULL, DEFAULT `0.2`           | Generation temperature                     |
| `max_tokens`     | `integer`   | NOT NULL, DEFAULT `1000`          | Output token ceiling                       |
| `refusal_phrase` | `text`      | NOT NULL                          | Refusal message when ungrounded            |
| `created_by`     | `text`      | NOT NULL, REFERENCES `user(id)`   | Operator author                            |
| `created_at`     | `timestamp` | NOT NULL, DEFAULT `now()`         | Version timestamp                          |

_Indexes:_

- `uniqueIndex("agent_version_number_idx").on(table.agentId, table.versionNumber)`

#### `agent_release`

Published release record connecting an agent to a specific immutable `agent_version`. For MVP, knowledge sources (`data_source` with `status = 'ready'`) resolve live per `(workspace_id, agent_id)`; immutable knowledge snapshots are deferred to Phase 4.

| Column         | Type        | Constraints                              | Description                   |
| :------------- | :---------- | :--------------------------------------- | :---------------------------- |
| `id`           | `text`      | Primary Key                              | Unique release ID (`rel_...`) |
| `agent_id`     | `text`      | NOT NULL, REFERENCES `agent(id)`         | Target agent                  |
| `version_id`   | `text`      | NOT NULL, REFERENCES `agent_version(id)` | Locked version                |
| `published_by` | `text`      | NOT NULL, REFERENCES `user(id)`          | Publisher user ID             |
| `changelog`    | `text`      | Nullable                                 | Release notes                 |
| `published_at` | `timestamp` | NOT NULL, DEFAULT `now()`                | Publication timestamp         |

#### `allowed_domain`

Permitted host origins for embeddable widget execution.

| Column       | Type        | Constraints                      | Description                                              |
| :----------- | :---------- | :------------------------------- | :------------------------------------------------------- |
| `id`         | `text`      | Primary Key                      | Unique ID                                                |
| `agent_id`   | `text`      | NOT NULL, REFERENCES `agent(id)` | Target agent                                             |
| `domain`     | `text`      | NOT NULL                         | Allowed origin (e.g. `app.example.com`, `*.example.com`) |
| `created_at` | `timestamp` | NOT NULL, DEFAULT `now()`        | Creation timestamp                                       |

_Indexes:_

- `uniqueIndex("allowed_domain_agent_domain_idx").on(table.agentId, table.domain)`

---

### 2.2 Knowledge Domain (`packages/db/src/schema/knowledge.ts`)

#### `data_source`

Logical knowledge source container.

| Column                 | Type        | Constraints                                  | Description                                    |
| :--------------------- | :---------- | :------------------------------------------- | :--------------------------------------------- |
| `id`                   | `text`      | Primary Key                                  | Unique source ID (`src_...`)                   |
| `workspace_id`         | `text`      | NOT NULL, REFERENCES `organization(id)`      | Tenant boundary                                |
| `agent_id`             | `text`      | NOT NULL, REFERENCES `agent(id)`             | Owning agent                                   |
| `type`                 | `text`      | NOT NULL                                     | Enum: `file`, `url`, `text`, `qa`              |
| `name`                 | `text`      | NOT NULL                                     | Display name / filename / URL                  |
| `status`               | `text`      | NOT NULL, DEFAULT `'pending'`                | Enum: `pending`, `indexing`, `ready`, `failed` |
| `storage_path`         | `text`      | Nullable                                     | S3 object key                                  |
| `content_hash`         | `text`      | NOT NULL                                     | SHA-256 hash for deduplication                 |
| `embedding_model`      | `text`      | NOT NULL, DEFAULT `'text-embedding-3-small'` | Embedding model identifier                     |
| `embedding_dimensions` | `integer`   | NOT NULL, DEFAULT `1536`                     | Vector dimension size                          |
| `total_tokens`         | `integer`   | DEFAULT `0`                                  | Estimated token count                          |
| `total_chunks`         | `integer`   | DEFAULT `0`                                  | Number of chunks produced                      |
| `last_synced_at`       | `timestamp` | Nullable                                     | Timestamp of last sync/crawl                   |
| `sync_schedule`        | `text`      | Nullable                                     | Recurrence cron/interval (e.g. `'daily'`)      |
| `metadata`             | `jsonb`     | Nullable                                     | Format-specific properties                     |
| `article_body`         | `text`      | Nullable                                     | Pasted article text as written (help center)   |
| `public_slug`          | `text`      | Nullable                                     | Help center address, unique per workspace      |
| `published_at`         | `timestamp` | Nullable                                     | Set while shown in the public help center      |
| `created_at`           | `timestamp` | NOT NULL, DEFAULT `now()`                    | Creation timestamp                             |
| `updated_at`           | `timestamp` | NOT NULL, `$onUpdate(() => new Date())`      | Last update timestamp                          |

_Indexes:_

- `index("data_source_workspace_agent_idx").on(table.workspaceId, table.agentId)`
- `index("data_source_content_hash_idx").on(table.workspaceId, table.contentHash)`
- `uniqueIndex("data_source_workspace_public_slug_idx").on(table.workspaceId, table.publicSlug).where(public_slug is not null)`

#### `document_chunk`

Indexed atomic text slice used for retrieval grounding.

| Column         | Type           | Constraints                             | Description                        |
| :------------- | :------------- | :-------------------------------------- | :--------------------------------- |
| `id`           | `text`         | Primary Key                             | Unique chunk ID (`chk_...`)        |
| `source_id`    | `text`         | NOT NULL, REFERENCES `data_source(id)`  | Parent source                      |
| `workspace_id` | `text`         | NOT NULL, REFERENCES `organization(id)` | Tenant boundary                    |
| `agent_id`     | `text`         | NOT NULL, REFERENCES `agent(id)`        | Owning agent                       |
| `chunk_index`  | `integer`      | NOT NULL                                | Sequential chunk order             |
| `content`      | `text`         | NOT NULL                                | Extracted text content             |
| `token_count`  | `integer`      | NOT NULL                                | Token size of chunk                |
| `page_number`  | `integer`      | Nullable                                | Source page number (for PDFs/docs) |
| `heading`      | `text`         | Nullable                                | Nearest parent section heading     |
| `embedding`    | `vector(1536)` | NOT NULL                                | Dense embedding (`pgvector`)       |
| `fts`          | `tsvector`     | Generated / Indexed                     | Postgres full-text search vector   |
| `created_at`   | `timestamp`    | NOT NULL, DEFAULT `now()`               | Creation timestamp                 |

_Indexes:_

- `index("document_chunk_source_idx").on(table.sourceId)`
- `index("document_chunk_workspace_agent_idx").on(table.workspaceId, table.agentId)`
- `index("document_chunk_embedding_hnsw_idx").using("hnsw", table.embedding.op("vector_cosine_ops"))`
- `index("document_chunk_fts_gin_idx").using("gin", table.fts)`

#### `ingestion_job`

Transactional execution tracking for async processing.

| Column          | Type        | Constraints                            | Description                                         |
| :-------------- | :---------- | :------------------------------------- | :-------------------------------------------------- |
| `id`            | `text`      | Primary Key                            | Job ID (`job_...`)                                  |
| `source_id`     | `text`      | NOT NULL, REFERENCES `data_source(id)` | Target source                                       |
| `status`        | `text`      | NOT NULL, DEFAULT `'queued'`           | Enum: `queued`, `processing`, `completed`, `failed` |
| `attempts`      | `integer`   | NOT NULL, DEFAULT `0`                  | Retry counter                                       |
| `error_message` | `text`      | Nullable                               | Failure diagnostics                                 |
| `started_at`    | `timestamp` | Nullable                               | Processing start                                    |
| `completed_at`  | `timestamp` | Nullable                               | Completion timestamp                                |

_Indexes:_

- `index("ingestion_job_source_idx").on(table.sourceId)`
- `index("ingestion_job_status_idx").on(table.status)`

---

### 2.3 Conversation & Operations Domain (`packages/db/src/schema/conversations.ts`)

#### `conversation`

Visitor interaction session.

| Column          | Type        | Constraints                             | Description                                 |
| :-------------- | :---------- | :-------------------------------------- | :------------------------------------------ |
| `id`            | `text`      | Primary Key                             | Conversation ID (`cnv_...`)                 |
| `workspace_id`  | `text`      | NOT NULL, REFERENCES `organization(id)` | Tenant boundary                             |
| `agent_id`      | `text`      | NOT NULL, REFERENCES `agent(id)`        | Serving agent                               |
| `visitor_id`    | `text`      | NOT NULL                                | Anonymous or verified visitor ID            |
| `status`        | `text`      | NOT NULL, DEFAULT `'active'`            | Enum: `active`, `escalated`, `closed`       |
| `channel`       | `text`      | NOT NULL, DEFAULT `'widget'`            | Enum: `widget`, `hosted`, `api`             |
| `lead_captured` | `boolean`   | NOT NULL, DEFAULT `false`               | Whether contact details were collected      |
| `escalated_to`  | `text`      | Nullable                                | External ID (e.g. Chatwoot conversation ID) |
| `created_at`    | `timestamp` | NOT NULL, DEFAULT `now()`               | Start timestamp                             |
| `updated_at`    | `timestamp` | NOT NULL, `$onUpdate(() => new Date())` | Last message timestamp                      |

_Indexes:_

- `index("conversation_workspace_agent_idx").on(table.workspaceId, table.agentId)`
- `index("conversation_visitor_idx").on(table.visitorId)`

#### `message`

Individual turn in a conversation.

| Column              | Type        | Constraints                             | Description                       |
| :------------------ | :---------- | :-------------------------------------- | :-------------------------------- |
| `id`                | `text`      | Primary Key                             | Message ID (`msg_...`)            |
| `conversation_id`   | `text`      | NOT NULL, REFERENCES `conversation(id)` | Parent conversation               |
| `sender_type`       | `text`      | NOT NULL                                | Enum: `visitor`, `agent`, `human` |
| `content`           | `text`      | NOT NULL                                | Message text (Markdown supported) |
| `is_refusal`        | `boolean`   | NOT NULL, DEFAULT `false`               | True when refusal guard triggered |
| `prompt_tokens`     | `integer`   | DEFAULT `0`                             | Tokens consumed in prompt         |
| `completion_tokens` | `integer`   | DEFAULT `0`                             | Tokens generated in completion    |
| `latency_ms`        | `integer`   | Nullable                                | Response generation time          |
| `created_at`        | `timestamp` | NOT NULL, DEFAULT `now()`               | Timestamp                         |

_Indexes:_

- `index("message_conversation_idx").on(table.conversationId)`
- `index("message_conversation_created_id_idx").on(table.conversationId, table.createdAt, table.id)` (cursor reads of a conversation, issue #44)
- `index("message_created_at_idx").on(table.createdAt)`

#### `message_source`

Citations backing an agent message.

| Column             | Type      | Constraints                                                        | Description                        |
| :----------------- | :-------- | :----------------------------------------------------------------- | :--------------------------------- |
| `id`               | `text`    | Primary Key                                                        | Unique ID                          |
| `message_id`       | `text`    | NOT NULL, REFERENCES `message(id)`                                 | Parent message                     |
| `chunk_id`         | `text`    | Nullable, REFERENCES `document_chunk(id)` (`onDelete: "set null"`) | Cited chunk (nullable on re-index) |
| `quoted_content`   | `text`    | NOT NULL                                                           | Snapshot of cited excerpt          |
| `similarity_score` | `real`    | NOT NULL                                                           | Relevance score (0.00 - 1.00)      |
| `citation_index`   | `integer` | NOT NULL                                                           | Position index `[1]`, `[2]`        |

_Indexes:_

- `index("message_source_message_idx").on(table.messageId)`
- `index("message_source_chunk_idx").on(table.chunkId)`

#### `feedback`

User sentiment rating on an agent response.

| Column       | Type        | Constraints                        | Description                   |
| :----------- | :---------- | :--------------------------------- | :---------------------------- |
| `id`         | `text`      | Primary Key                        | Unique ID                     |
| `message_id` | `text`      | NOT NULL, REFERENCES `message(id)` | Target message                |
| `score`      | `integer`   | NOT NULL                           | 1 (positive) or -1 (negative) |
| `comment`    | `text`      | Nullable                           | Optional visitor feedback     |
| `created_at` | `timestamp` | NOT NULL, DEFAULT `now()`          | Timestamp                     |

_Indexes:_

- `index("feedback_message_idx").on(table.messageId)`

#### `lead`

Captured prospective customer details.

| Column            | Type        | Constraints                             | Description              |
| :---------------- | :---------- | :-------------------------------------- | :----------------------- |
| `id`              | `text`      | Primary Key                             | Unique ID (`lead_...`)   |
| `workspace_id`    | `text`      | NOT NULL, REFERENCES `organization(id)` | Tenant boundary          |
| `conversation_id` | `text`      | NOT NULL, REFERENCES `conversation(id)` | Originating conversation |
| `email`           | `text`      | NOT NULL                                | Captured email           |
| `name`            | `text`      | Nullable                                | Captured name            |
| `phone`           | `text`      | Nullable                                | Captured phone number    |
| `metadata`        | `jsonb`     | Nullable                                | Custom form field data   |
| `created_at`      | `timestamp` | NOT NULL, DEFAULT `now()`               | Creation timestamp       |

_Indexes:_

- `index("lead_workspace_idx").on(table.workspaceId)`
- `index("lead_conversation_idx").on(table.conversationId)`

#### `unresolved_inquiry`

Triage queue for customer questions that failed grounding or triggered refusals.

| Column            | Type        | Constraints                             | Description                           |
| :---------------- | :---------- | :-------------------------------------- | :------------------------------------ |
| `id`              | `text`      | Primary Key                             | Inquiry ID (`unr_...`)                |
| `workspace_id`    | `text`      | NOT NULL, REFERENCES `organization(id)` | Tenant boundary                       |
| `agent_id`        | `text`      | NOT NULL, REFERENCES `agent(id)`        | Target agent                          |
| `conversation_id` | `text`      | NOT NULL, REFERENCES `conversation(id)` | Originating conversation              |
| `question`        | `text`      | NOT NULL                                | Unresolved customer prompt            |
| `status`          | `text`      | NOT NULL, DEFAULT `'new'`               | Enum: `new`, `added_to_kb`, `ignored` |
| `frequency`       | `integer`   | NOT NULL, DEFAULT `1`                   | Repeated query counter                |
| `resolved_by`     | `text`      | Nullable, REFERENCES `user(id)`         | Operator who triaged query            |
| `created_at`      | `timestamp` | NOT NULL, DEFAULT `now()`               | Creation timestamp                    |
| `updated_at`      | `timestamp` | NOT NULL, `$onUpdate(() => new Date())` | Last occurrence timestamp             |

_Indexes:_

- `index("unresolved_inquiry_workspace_agent_idx").on(table.workspaceId, table.agentId)`
- `index("unresolved_inquiry_status_idx").on(table.status)`

---

### 2.4 Governance & Audit Domain (`packages/db/src/schema/operations.ts`)

#### `audit_event`

Tamper-evident audit log for privileged operations.

| Column          | Type        | Constraints                                              | Description                                          |
| :-------------- | :---------- | :------------------------------------------------------- | :--------------------------------------------------- |
| `id`            | `text`      | Primary Key                                              | Event ID (`aud_...`)                                 |
| `workspace_id`  | `text`      | NOT NULL, REFERENCES `organization(id)`                  | Tenant boundary                                      |
| `actor_type`    | `text`      | NOT NULL, DEFAULT `'user'`                               | Enum: `user`, `system`, `webhook`                    |
| `actor_id`      | `text`      | Nullable, REFERENCES `user(id)` (`onDelete: "set null"`) | Operator performing action (null for system)         |
| `action`        | `text`      | NOT NULL                                                 | E.g. `agent.publish`, `source.delete`, `role.change` |
| `resource_type` | `text`      | NOT NULL                                                 | E.g. `agent`, `data_source`, `api_key`               |
| `resource_id`   | `text`      | NOT NULL                                                 | Target resource identifier                           |
| `ip_address`    | `text`      | Nullable                                                 | Client IP                                            |
| `user_agent`    | `text`      | Nullable                                                 | Client User Agent                                    |
| `diff`          | `jsonb`     | Nullable                                                 | Before/after state snapshot                          |
| `created_at`    | `timestamp` | NOT NULL, DEFAULT `now()`                                | Event timestamp                                      |

_Indexes:_

- `index("audit_event_workspace_created_idx").on(table.workspaceId, table.createdAt)`
- `index("audit_event_resource_idx").on(table.workspaceId, table.resourceType, table.resourceId)`

#### `ai_cost_event`

Fine-grained token and operational cost ledger.

| Column               | Type             | Constraints                             | Description          |
| :------------------- | :--------------- | :-------------------------------------- | :------------------- |
| `id`                 | `text`           | Primary Key                             | Cost event ID        |
| `workspace_id`       | `text`           | NOT NULL, REFERENCES `organization(id)` | Tenant boundary      |
| `agent_id`           | `text`           | NOT NULL, REFERENCES `agent(id)`        | Serving agent        |
| `model`              | `text`           | NOT NULL                                | Model identifier     |
| `prompt_tokens`      | `integer`        | NOT NULL                                | Input tokens         |
| `completion_tokens`  | `integer`        | NOT NULL                                | Output tokens        |
| `estimated_cost_usd` | `numeric(10, 6)` | NOT NULL                                | Computed cost in USD |
| `created_at`         | `timestamp`      | NOT NULL, DEFAULT `now()`               | Timestamp            |

_Indexes:_

- `index("ai_cost_event_workspace_created_idx").on(table.workspaceId, table.createdAt)`
- `index("ai_cost_event_agent_idx").on(table.agentId)`

---

### 2.5 Phase 2+ Supporting Tables (Contracts)

- **`contact`:** `id`, `workspace_id` (NOT NULL FK), `external_id`, `email`, `name`, `created_at`.
- **`agent_api_key`:** `id`, `workspace_id` (NOT NULL FK), `agent_id` (NOT NULL FK), `name`, `key_hash`, `key_prefix`, `last_used_at`, `created_at`.
- **`chatwoot_mapping` (Issue 13 / P2):** `id`, `workspace_id` (NOT NULL FK), `conversation_id` (FK), `chatwoot_account_id`, `chatwoot_inbox_id`, `chatwoot_conversation_id`, `created_at`.
- **`webhook_delivery` (Issue 13 / P2):** `id`, `workspace_id` (NOT NULL FK), `provider`, `delivery_id` (unique), `status`, `payload_hash`, `received_at`.
