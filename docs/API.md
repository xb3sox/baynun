# Baynun — REST API & Streaming Specification

Purpose: REST and streaming API. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Framework:** Hono 4.13.7 mounted at `/api`  
**Status:** Approved for Phase 0 Review

---

## 1. Authentication & Tenant Resolution

Baynun exposes two categories of endpoints:

1. **Authenticated Management API (`/api/agents/*`, `/api/knowledge/*`, `/api/conversations/*`):**
   - Requires session cookie or `Authorization: Bearer <agent_api_key>`.
   - Middleware `enforceAuth` verifies user identity.
   - Middleware `enforceOrganization` validates active workspace membership.
2. **Public Widget API (`/api/widget/*`):**
   - Unauthenticated / visitor session endpoint.
   - Requires valid `Origin` header matching the agent's `allowed_domains`.
   - Optional `X-Visitor-Signature` header for identified visitors.

---

## 2. API Endpoints Specification

### 2.1 Agent Lifecycle (`/api/agents`)

#### `GET /api/agents`

List the agents in the active workspace, newest first, one page at a time.

- **Headers:** `Cookie: session=...`
- **Query:** `limit` (1–100, default 100: one page holds any plan's agent quota), `cursor` (the previous page's `nextCursor`).
- **Response:** `200 OK`
  ```json
  {
    "agents": [
      {
        "id": "agt_01h...",
        "name": "Customer Support Agent",
        "slug": "support-agent",
        "status": "active",
        "currentReleaseId": "rel_01h...",
        "createdAt": "2026-11-05T20:00:00Z"
      }
    ],
    "nextCursor": null
  }
  ```

#### `POST /api/agents`

Create a new agent draft in the workspace.

- **Request Body (Zod validated):**
  ```json
  {
    "name": "Billing Assistant",
    "slug": "billing-assistant",
    "description": "Answers billing and invoice questions"
  }
  ```
- **Response:** `201 Created`

#### `POST /api/agents/:id/releases`

Publish an immutable release for the agent.

- **Permission Required:** `agent:publish` (Admin or Owner role)
- **Request Body:**
  ```json
  {
    "systemPrompt": "You are a helpful billing assistant...",
    "modelProvider": "openai",
    "modelName": "gpt-4o",
    "temperature": 0.2,
    "refusalPhrase": "I could not verify that from the available sources.",
    "changelog": "Added 2026 refund guidelines"
  }
  ```
- **Response:** `201 Created`

---

### 2.2 Knowledge Ingestion (`/api/knowledge`)

#### `POST /api/knowledge/sources/upload-url`

Generate a presigned S3 URL for direct document upload.

- **Request Body:**
  ```json
  {
    "agentId": "agt_01h...",
    "filename": "annual-report.pdf",
    "contentType": "application/pdf",
    "sizeBytes": 4194304
  }
  ```
- **Response:** `200 OK`
  ```json
  {
    "sourceId": "src_01h...",
    "uploadUrl": "https://s3.us-east-1.amazonaws.com/bucket/...?X-Amz-Signature=..."
  }
  ```

#### `POST /api/knowledge/sources/:id/process`

Trigger asynchronous parsing, chunking, and indexing.

- **Response:** `202 Accepted`
  ```json
  {
    "jobId": "job_01h...",
    "status": "queued"
  }
  ```

---

### 2.3 Grounded Chat & Streaming (`/api/chat` & `/api/widget/chat`)

#### `POST /api/widget/chat`

Stream grounded agent response to the public widget or hosted chat.

- **Headers:**
  - `Origin: https://clientdomain.com`
  - `Content-Type: application/json`
- **Request Body:**
  ```json
  {
    "agentId": "agt_01h...",
    "conversationId": "cnv_01h...",
    "visitorId": "vis_01h...",
    "messages": [{ "role": "user", "content": "How do I reset my password?" }]
  }
  ```
- **Response:** `200 OK` (`text/event-stream; charset=utf-8`)
  - Server-Sent Events (SSE) compliant stream emitting delta tokens and source citations:
  ```
  data: {"type": "citation", "citation": {"id": "1", "source": "Auth-Guide.pdf", "page": 4}}
  data: {"type": "text-delta", "text": "To reset "}
  data: {"type": "text-delta", "text": "your password [1]..."}
  data: {"type": "finish", "finishReason": "stop"}
  ```

---

### 2.4 Human Escalation & Webhooks (`/api/escalation/webhooks/chatwoot`)

#### `POST /api/escalation/webhooks/chatwoot`

Receive incoming agent responses from Chatwoot.

- **Headers:** `X-Chatwoot-Signature: sha256=...`
- **Event Handled:** `message_created` (when `message_type == 'outgoing'`)
- **Action:** Syncs human agent's text into the active customer conversation.
- **Response:** `200 OK`
