# Baynun — API

Purpose: API surface, auth, conventions and streaming. Last reviewed: 2026-12-22.

One Hono app serves everything under `/api`. The routers are the source of truth: start at `packages/api/src/index.ts`.

| You need                     | Look at                                                                            |
| :--------------------------- | :--------------------------------------------------------------------------------- |
| The public API for customers | [`api/public-v1.yaml`](./api/public-v1.yaml), served at `GET /api/v1/openapi.json` |
| A workspace route            | `packages/api/src/modules/organization/router.ts`, then the module's router        |
| Types in the web app         | The Hono client, typed from `AppRouter`                                            |

Only `/api/v1` is a public contract. Everything else is internal and may change with the web app.

---

## 1. Route families and auth

The main families; `packages/api/src/index.ts` has every mount (also avatars, help center, demo, waitlist and OAuth callbacks).

| Family                                                | Auth                                                                                  |
| :---------------------------------------------------- | :------------------------------------------------------------------------------------ |
| `/api/organizations/:id/*` (most workspace resources) | Session cookie, membership and role                                                   |
| `/api/user/*`                                         | Session                                                                               |
| `/api/billing/*`                                      | Session; a workspace is named by `referenceId`, and its billing permission is checked |
| `/api/ai/*`                                           | Session; uses the session's active organization, and checks membership                |
| `/api/admin/*`                                        | Platform admin session                                                                |
| `/api/auth/*`                                         | Better Auth                                                                           |
| `/api/widget/*` (widget and hosted chat)              | None to start; allowed origin, then a visitor token                                   |
| `/api/v1/*`                                           | `Authorization: Bearer` workspace API key with scopes; `openapi.json` is open         |
| `/api/v1/mcp`                                         | The same key; it must have scopes                                                     |
| Webhooks (billing, helpdesk, channels, stores)        | Signature or secret token of the sender                                               |
| `/api/health`, `/api/ready`, `/api/worker-health`     | None                                                                                  |
| `/api/status`                                         | Platform admin session (open in local development)                                    |

Agents, and everything under an agent, are workspace resources: `/api/organizations/:id/agents/:agentId/` holds `sources`, `chat`, `tools`, `evals`, `releases`, `versions` and `domains`.

### Workspace routes (`/api/organizations/:id/*`)

1. `enforceAuth`: signed in, else 401. The router also applies the workspace's two-factor policy.
2. `enforceMembership` or `enforceOrganizationPermission`: checks the `:id` in the path, else 403. The active organization in the session is not trusted here.
3. The handler filters every query by that id. A child id from another workspace is refused or not found.

API keys do not work on these routes. Roles: `packages/auth/src/rbac/roles.ts`. Publishing an agent, managing its tools and creating API keys are **owner only**.

A new workspace route needs a row in the tenancy matrix ([`TESTING.md`](../TESTING.md) section 3).

### Widget routes

- The `Origin` (on reads, `Referer` also counts) must be the app itself or one of the agent's allowed domains, else 403 `widget.origin_not_allowed`. The two public lookups by slug have no origin check. CORS is open on purpose: this check, not CORS, is the gate.
- The first reply returns `X-Conversation-Id` and `X-Visitor-Token`. Send the token back to continue or read that conversation.
- Reading `/messages` marks the staff replies it returns as seen, which the inbox shows; add `?seen=0` when nobody is looking. `/unread` returns only the status and the number of unseen staff replies after the visitor's last message; it marks nothing and does not renew the token. Both need the conversation's own visitor token.
- A website can identify its signed-in user with a signed id; see `packages/api/src/modules/widget/router.ts`.

---

## 2. Conventions

- **Validation:** Zod through `validate`. A bad body or query answers 422.
- **Errors:** JSON with `code`, `message`, `status` and `path`. Branch on `code`; `message` may be in English even for Arabic users.
- **Rate limits:** 429 with `Retry-After` and `X-RateLimit-*` headers.
- **Body size:** capped before parsing, 413 above it (`packages/api/src/modules/abuse/body-limit.ts`).
- **Paging:** `limit` and `cursor` in, `nextCursor` out; `null` means the last page.
- **Slow work:** answers 202 with a `jobId`; read it at `sources/jobs/:jobId` under the agent.
- **CSRF:** cookie routes check the origin. Only routes with their own proof (signature, visitor token, API key) are exempt; the list is in `packages/api/src/index.ts`.

---

## 3. Uploading knowledge

Under `/api/organizations/:id/agents/:agentId/sources`:

1. `POST /upload-url` returns a signed URL and a `sourceId`.
2. `PUT` the file to that URL. It goes straight to storage.
3. `POST /:sourceId/process` queues it (202). Calling it again joins the run already queued.

Pasted text (`POST /inline`) and websites (`POST /crawl`) are queued in one call. `POST /:sourceId/resync` reads a source again.

---

## 4. Chat streaming

`POST /api/widget/:agentId/chat/stream` answers with server-sent events in the AI SDK UI message format.

- Only the newest user message is used. History comes from the database.
- Errors after the stream starts arrive as an `error` event, not an HTTP status.
- `X-Refusal` marks a reply refused before the model ran. A refusal written by the model has no such header.

`POST /api/v1/messages` runs the same engine and returns one JSON answer, without streaming. The dashboard playground uses the agent's `chat` routes.

---

## 5. Public API and MCP

- Every key is limited per minute; rejected keys are limited per IP address.
- `messages`, `openapi.json` and removing a hook are always on. The other v1 routes exist only when `ZAPIER_ENABLED=true`; otherwise they answer 404.
- `packages/api/src/test/api-key-auth.test.ts` checks that every operation served with the Zapier flag off is in the YAML. Nothing checks the flag-gated routes or extra YAML entries, so change both by hand.
- The MCP server takes one JSON-RPC message per request and offers only the tools the key's scopes allow.

---

## 6. Webhooks

**Received**

- Billing: `/api/billing/webhook/<provider>`, for the selected provider only ([`OPERATIONS.md`](./OPERATIONS.md) section 4).
- Chatwoot: `/api/escalation/webhooks/chatwoot`. `X-Chatwoot-Signature` (HMAC) and a timestamp window are checked, and repeats are dropped. A teammate's public reply is added to the conversation and sent on the customer's channel (WhatsApp, Telegram, Messenger, Instagram or email), like a staff reply from the inbox; private notes are not.
- Others live with their module in `packages/api/src/modules/`. Verify the sender before reading the body, and make repeats harmless.

**Sent** to customers' endpoints: signed, retried with backoff, then dead-lettered. The format is described in [`api/public-v1.yaml`](./api/public-v1.yaml).
