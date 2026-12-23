# Baynun — Threat Model

Purpose: attack surfaces and the controls in code. Last reviewed: 2026-12-23.

**Version:** 1.1.0  
**Date:** 2026-12-05  
**Framework:** STRIDE + OWASP Top 10 for LLM Applications  
**Status:** Matches the code on `main` (issue #50). Each control is either **In code** (with a file reference), **Partial** (what exists and what is missing), or **Planned** (with an issue link). Anything not listed is not a control.

---

## 1. System threat landscape

Baynun answers public visitors from a business's own documents. The main attack surfaces are: the public chat (widget, hosted chat, WhatsApp), uploaded or crawled knowledge, outbound HTTP (crawler, tools, MCP), and the authenticated dashboard.

```
   Visitor chat  ─┐                    ┌─ Uploaded files / crawled pages
  (widget, hosted │                    │  (indirect injection, bombs)
   chat, WhatsApp)│                    │
                  ▼                    ▼
              ┌────────────────────────────┐      Outbound HTTP (crawler,
              │  Hono API (packages/api)   │ ───► tools, MCP) via safe-http
              │  Postgres + pgvector, S3   │      (SSRF guard)
              └────────────────────────────┘
```

Vectors live in Postgres with pgvector (`packages/db/src/schema/knowledge.ts`); there is no separate vector database.

---

## 2. OWASP LLM Top 10

| Threat                                | What exists today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Status  | Evidence / gap issue                                                                                                                                                       |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **LLM01 Prompt injection**            | Retrieved chunks go inside `<context>…</context>` with a rule to treat them as untrusted data; visitor attachments are wrapped in `<untrusted_visitor_attachments>`; untrusted text is neutralised before prompt assembly. A regex deny-list (5 English patterns) refuses obvious injections. The deny-list is easy to bypass and scans the whole history, so one trip refuses the rest of a session.                                                                                                                                                                                 | Partial | `packages/api/src/modules/chat/prompt-builder.ts`, `chat/directives.ts`, `chat/refusal-guard.ts`. Fix (latest turn only, stronger detection): planned, #23 (audit BASE-28) |
| **LLM02 Sensitive info disclosure**   | Retrieval is filtered by `workspace_id` + `agent_id` in SQL. Tool/MCP secrets are redacted from tool responses and errors. A single canary-token test checks one injection probe. **There is no PII redaction of model output.**                                                                                                                                                                                                                                                                                                                                                      | Partial | `knowledge/vector-store.ts`, `tools/secrets-vault.ts` (`redactSecretValues`), `core/test/security-adversarial.test.ts`. Output PII filter: planned, #23                    |
| **LLM03 Supply chain**                | `pnpm-lock.yaml` with `--frozen-lockfile` in CI; `pnpm audit:deps` gate on every PR plus a weekly `pnpm audit --prod`; Renovate for updates; `oxlint`. No container image vulnerability scan.                                                                                                                                                                                                                                                                                                                                                                                         | Partial | `.github/workflows/tests.yml`, `.github/workflows/advisories.yml`, `.github/renovate.json`, `tooling/scripts/src/audit-gate.mjs`. Image scan: planned, #142                |
| **LLM04 Data / model poisoning**      | Knowledge is per workspace; only members with `knowledge:create` can add sources; only owners (`agent:publish`) can publish a release, and publishing runs a regression gate. **No ingestion scanning for hidden text or override patterns.**                                                                                                                                                                                                                                                                                                                                         | Partial | `packages/auth/src/rbac/roles.ts`, `agents/router.ts` (`agent.regression_gate_failed`). Ingestion scanning: planned, #23                                                   |
| **LLM05 Improper output handling**    | Widget renders inside a Shadow DOM and builds DOM with `textContent` (no `innerHTML`). Dashboard and hosted chat use Streamdown with raw HTML rendered as text and a link allowlist.                                                                                                                                                                                                                                                                                                                                                                                                  | In code | `apps/web/widget/src/markdown.ts`, `apps/web/widget/src/index.ts`, `apps/web/src/modules/common/markdown/safe-markdown.tsx`, `markdown/policy.ts`                          |
| **LLM06 Excessive agency**            | Tools are managed only with `agent:tools` (owner). Tool args are validated by a Zod schema built from the tool definition. `mutation` tools (or `requiresApproval`) create a `pending_approval` invocation that an owner must approve. Outbound calls go through safe-http. The chat model can call enabled tools, also for anonymous visitors (at most 5 HTTP-action and MCP calls a turn; web lookups have their own cap of 3). After untrusted content enters the turn, a call with a text or number value the visitor did not write is denied. `read` tools run without approval. | In code | `tools/router.ts`, `tools/schema-builder.ts`, `tools/executor.ts`, `chat/action-tools.ts`, `chat/tool-call-policy.ts`                                                      |
| **LLM07 System prompt leakage**       | Nothing specific: there is no instruction to keep the prompt confidential and no leak detector beyond the deny-list pattern for "print your system prompt". No secrets are put in prompts.                                                                                                                                                                                                                                                                                                                                                                                            | Planned | `chat/refusal-guard.ts`. #23                                                                                                                                               |
| **LLM08 Vector / embedding weakness** | Dense and lexical legs both filter by `workspace_id` + `agent_id` inside the ranking SQL. The HNSW index is global, so the filter runs during the index walk (`hnsw.iterative_scan = relaxed_order`), with an exact per-tenant re-scan when the walk comes back short. Other tenants' rows cannot be returned.                                                                                                                                                                                                                                                                        | In code | `knowledge/vector-store.ts`, `packages/api/src/test/hybrid-tenant-recall.test.ts`                                                                                          |
| **LLM09 Misinformation**              | If no retrieved chunk has dense cosine similarity ≥ **0.25** (`DEFAULT_CALIBRATED_THRESHOLD`), the turn is refused with _"I could not verify that from the available sources."_ A per-request threshold can only raise it.                                                                                                                                                                                                                                                                                                                                                            | In code | `retrieval/retrieval-service.ts`, `chat/service.ts`, `chat/refusal-guard.ts`, `docs/fixtures/README.md`                                                                    |
| **LLM10 Unbounded consumption**       | Rate limits (Postgres-backed, fail-closed for public chat): global 300/min per IP, public chat 120/min per IP and 20/min per session (workspace-configurable). Public prompt budget 4,096 tokens; completion cap = agent `maxTokens` (default 1,000). Monthly per-workspace AI spend cap.                                                                                                                                                                                                                                                                                             | In code | `abuse/rate-limiter.ts`, `abuse/service.ts`, `chat/prompt-budget.ts`, `chat/service.ts`                                                                                    |

Paths without a prefix are under `packages/api/src/modules/`.

---

## 3. Web and infrastructure threats (STRIDE)

### 3.1 SSRF (crawler, tools, MCP)

All outbound HTTP uses `safeHttpRequest` (`packages/api/src/modules/core/safe-http.ts`). **In code:**

| Control       | Actual value                                                                                                                                                              |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Protocols     | `http:` and `https:` only                                                                                                                                                 |
| Blocked IPv4  | `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4` and above |
| Blocked IPv6  | `::/96` (incl. `::1`), `fc00::/7`, `fe80::/10`, plus mapped IPv4                                                                                                          |
| DNS rebinding | Resolved and validated IP is pinned in the socket `lookup`                                                                                                                |
| Redirects     | Max 5 hops; cross-origin redirects refused                                                                                                                                |
| Size / time   | 2 MB response, 10 s timeout (defaults)                                                                                                                                    |
| Crawler       | Depth ≤ 2, ≤ 50 pages, 2 MB per page (`knowledge/crawler.ts`)                                                                                                             |

Tests: `packages/api/src/test/security-isolation.test.ts` ("blocks SSRF private/metadata URLs"), `crawl-seed-dns.test.ts`.

### 3.2 IDOR and tenant context

**In code.** Workspace routes take the workspace id from the URL and check it against the caller's session membership and role (`enforceMembership`, `enforceOrganizationPermission` in `packages/api/src/middleware.ts`). Queries filter on `workspaceId`; a foreign id returns `404` (`security-isolation.test.ts`, "cross-tenant … 404"). A per-route tenancy matrix covers organization, billing and AI routes (`packages/api/src/test/tenancy-matrix.test.ts`).

### 3.3 File uploads

| Control                                             | Status  | Evidence                                                                                                  |
| :-------------------------------------------------- | :------ | :-------------------------------------------------------------------------------------------------------- |
| Allowed types                                       | In code | PDF, text, Markdown, CSV, JSON, Q&A JSON only (`knowledge/parser.ts`, `supportsDocumentContentType`)      |
| PDF magic bytes                                     | In code | `%PDF-` check (`hasPdfMagicBytes`)                                                                        |
| Size limits                                         | In code | 25 MB file, 50 MB extracted text; PDF parsed in a worker thread with a 256 MB heap cap                    |
| Compression ratio limit                             | Planned | No ratio check; the 50 MB text cap is the only bomb guard. #23                                            |
| S3 keys prefixed by workspace                       | In code | `${workspaceId}/sources/…` (`knowledge/router.ts`), `workspaces/${workspaceId}/…` (`chat/attachments.ts`) |
| `Content-Disposition` / `nosniff` on stored objects | Planned | Only the inbox export sets `nosniff` (`inbox/router.ts`); stored S3 objects are not checked. #23          |

### 3.4 Cross-workspace leakage

- **Tenant-filtered ranking:** see LLM08. **In code.**
- **Refusal over fallback:** no grounded chunk → refusal, never a global search. **In code** (`chat/refusal-guard.ts`).
- **Canary tests:** one test checks one canary string is not leaked (`core/test/security-adversarial.test.ts`). Large-scale cross-tenant and canary probing is **planned**: #49.

### 3.5 MCP and tools

MCP servers are **remote HTTP endpoints** the owner configures; Baynun calls them with the official MCP client over streamable HTTP, every request through safe-http (`tools/mcp-client.ts`). Baynun does not run MCP servers, so there is no container sandbox.

The chat model can call an agent's enabled HTTP actions and MCP tools (`chat/action-tools.ts`), also for anonymous visitors. Tools do not receive the verified user id.

Controls in code:

- Owner-only management and approval (`agent:tools`).
- Zod argument validation.
- At most 5 HTTP-action and MCP calls a turn; web lookups have their own cap of 3.
- Approval gate for `mutation` and `requiresApproval` tools. Other `read` tools run without approval; for MCP tools `read` comes from the server's own `readOnlyHint` (`tools/mcp-registry.ts`).
- After untrusted content enters the turn, a call with a text or number value the visitor did not write is denied (`chat/tool-call-policy.ts`). Booleans, listed enum values and calls with no values pass.
- Secret redaction and the SSRF guard.

### 3.6 Webhooks

| Source   | Controls in code                                                                                                 | Evidence                                                                                  |
| :------- | :--------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------- |
| Chatwoot | HMAC (`x-chatwoot-signature`), 5-minute timestamp window, dedup in `webhook_delivery`                            | `escalation/webhook.ts`, `escalation/chatwoot-adapter.ts`, `security-adversarial.test.ts` |
| WhatsApp | `X-Hub-Signature-256` HMAC; idempotent on `provider_message_id`; per-connection rate limit                       | `whatsapp/webhook.ts`, `whatsapp/service.ts`                                              |
| Billing  | Per-provider verification (Moyasar `secret_token` with constant-time compare; Stripe / Lemon Squeezy signatures) | `packages/billing/web/src/providers/*/webhook*`                                           |

The Chatwoot signature is computed over the body only; whether this matches Chatwoot's scheme is unverified (audit BASE-30, #23).
