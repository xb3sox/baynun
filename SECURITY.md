# Baynun — Security Policy & Controls

Purpose: security policy, reporting and controls. Last reviewed: 2026-12-23.

**Version:** 1.1.0  
**Date:** 2026-12-05  
**Status:** Matches the code on `main` (issue #50). Every control below is **In code** (with a file reference), **Partial**, or **Planned** (with an issue link). See also [`THREAT_MODEL.md`](THREAT_MODEL.md).

---

## 1. Reporting a vulnerability

Report security concerns privately to **security@baynun.com**, or through a GitHub private vulnerability report. Do not open a public issue.

---

## 2. Architecture and invariants

```
[Browser / Widget / WhatsApp]
       │  Origin allowlist (widget), signed visitor token, webhook HMAC
       ▼
[Hono API — packages/api]  ── Better Auth session, rate limits, body limits
       │                   ── Membership + RBAC per workspace route
       ▼
[Module services]          ── Queries filtered by workspace_id (+ agent_id)
       ▼
[Postgres + pgvector, S3]  ── Tenant filter inside the ranking SQL; S3 keys prefixed by workspace
```

| Invariant                        | Status  | Evidence                                                                                                                                                                                                                                                                                                                                                                       |
| :------------------------------- | :------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client workspace ids are checked | In code | The workspace id comes from the URL and is checked against the session's membership and role (`enforceMembership`, `enforceOrganizationPermission` in `packages/api/src/middleware.ts`). Foreign ids return 404 (`packages/api/src/test/security-isolation.test.ts`). Per-route matrix for organization, billing and AI routes: `packages/api/src/test/tenancy-matrix.test.ts` |
| Tenant-filtered vector search    | In code | pgvector search filters `workspace_id` + `agent_id` inside the ranking SQL (`packages/api/src/modules/knowledge/vector-store.ts`, `packages/api/src/test/hybrid-tenant-recall.test.ts`)                                                                                                                                                                                        |
| Storage keys scoped              | In code | `${workspaceId}/sources/…` (`knowledge/router.ts`), `workspaces/${workspaceId}/…` (`chat/attachments.ts`)                                                                                                                                                                                                                                                                      |
| Secrets encrypted at rest        | In code | Tool secrets and WhatsApp tokens are AES-256-GCM encrypted with a key derived from `SECRETS_ENCRYPTION_KEY` (falls back to `BETTER_AUTH_SECRET` outside production) and never returned to the client (`packages/api/src/modules/tools/secrets-vault.ts`)                                                                                                                       |
| Migrations reviewed by a human   | Process | DB/migration PRs carry the `human` label and are merged by the owner (`AGENTS.md`, step 8)                                                                                                                                                                                                                                                                                     |

Module paths are under `packages/api/src/modules/`.

---

## 3. Authentication and authorization

| Control               | Status  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| :-------------------- | :------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Better Auth sessions  | In code | `packages/auth/src/server.ts`; 5-minute `cookieCache` (a revoked session can live up to 5 minutes, audit BASE-30)                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Passkeys and TOTP 2FA | In code | `passkey()`, `twoFactor()` plugins in `packages/auth/src/server.ts`. 2FA is optional; requiring it for owners/admins: #151                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Trusted origins       | In code | `trustedOrigins` in `packages/auth/src/server.ts`, `packages/auth/src/lib/utils.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Auth rate limits      | In code | Postgres-backed store (`packages/auth/src/lib/rate-limit.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Breached passwords    | In code | `breachedPassword()` in `packages/auth/src/lib/breached-password.ts` (#913): sign-up, change, reset and admin-set passwords are checked against the Have I Been Pwned range API at hash time, after the endpoint has validated the session, current password or reset token. Only the 5-char SHA-1 prefix leaves the server (k-anonymity). Fail-open: on API error or 3 s timeout the password is allowed and a warning is logged, so sign-up never depends on a third party. `AUTH_BREACHED_PASSWORD_CHECK` (unset = on, off under `NODE_ENV=test` and in E2E); unit tests mock `fetch` |
| Invite-only sign-up   | In code | `enforceSignupInvitation()` in `packages/auth/src/lib/invite-only.ts` (#1030), called from the user-create hook, so every sign-up method passes it. A password sign-up also needs the signed token of the emailed link (`invite-token.ts`). `AUTH_INVITE_ONLY`: [OPERATIONS](docs/OPERATIONS.md) section 4. Test: `packages/api/src/test/invite-only-signup.test.ts`                                                                                                                                                                                                                     |

### RBAC matrix (`packages/auth/src/rbac/roles.ts`)

| Permission                            | Member | Admin | Owner |
| :------------------------------------ | :----: | :---: | :---: |
| `billing:read`                        |  YES   |  YES  |  YES  |
| `billing:create`                      |   NO   |  YES  |  YES  |
| `billing:update`, `delete`            |   NO   |  NO   |  YES  |
| `agent:read`                          |  YES   |  YES  |  YES  |
| `agent:create`, `update`              |   NO   |  YES  |  YES  |
| `agent:publish`, `delete`             |   NO   |  NO   |  YES  |
| `agent:tools` (tools, MCP, approvals) |   NO   |  NO   |  YES  |
| `knowledge:read`                      |  YES   |  YES  |  YES  |
| `knowledge:create`, `sync`, `delete`  |   NO   |  YES  |  YES  |
| `apikey:read`                         |   NO   |  YES  |  YES  |
| `apikey:create`, `revoke`             |   NO   |  NO   |  YES  |
| `audit:read`                          |   NO   |  YES  |  YES  |

---

## 4. Tools and MCP

MCP servers are remote HTTP endpoints configured by an owner; Baynun calls them with the official MCP client over streamable HTTP and does not host them (no container sandbox). The chat model can call an agent's enabled HTTP actions and MCP tools, also for anonymous visitors. Tools do not receive the verified user id.

| Control                                 | Status  | Evidence                                                                                                                                                                                                                               |
| :-------------------------------------- | :------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner-only tool management and approval | In code | `agent:tools` on every change and approval route in `packages/api/src/modules/tools/router.ts`; any member can read an agent's tools, web search settings and call history                                                             |
| Argument validation                     | In code | Zod schema built per tool (`tools/schema-builder.ts`, `tools/executor.ts`)                                                                                                                                                             |
| Approval gate for state-changing tools  | In code | `mutation` / `requiresApproval` tools create a `pending_approval` invocation (`tools/executor.ts`). Other `read` tools run without approval; for MCP tools `read` comes from the server's own `readOnlyHint` (`tools/mcp-registry.ts`) |
| SSRF-safe outbound calls                | In code | `core/safe-http.ts` (see `THREAT_MODEL.md` §3.1)                                                                                                                                                                                       |
| Secrets redacted from tool output       | In code | `redactSecretValues*` in `tools/secrets-vault.ts`                                                                                                                                                                                      |
| Tools called by the chat model          | In code | Enabled tools only, at most 5 HTTP-action and MCP calls a turn; web lookups have their own cap of 3 (`chat/action-tools.ts`, `chat/web-tools.ts`)                                                                                      |
| Unrequested calls denied                | Partial | After untrusted content enters the turn, a call with a text or number value the visitor did not write is denied (`chat/tool-call-policy.ts`). Booleans, listed enum values and calls with no values pass                               |

---

## 5. Ingestion and retrieval

| Control                                                | Status  | Evidence                                                                                                           |
| :----------------------------------------------------- | :------ | :----------------------------------------------------------------------------------------------------------------- |
| Retrieved chunks delimited as untrusted data           | In code | `<context>` block and grounding rules in `chat/prompt-builder.ts`                                                  |
| Injection deny-list                                    | Partial | 5 regexes in `chat/refusal-guard.ts`; easy to bypass and scans the whole history. Fix planned: #23 (audit BASE-28) |
| Grounded refusal, threshold 0.25                       | In code | `DEFAULT_CALIBRATED_THRESHOLD` in `retrieval/retrieval-service.ts`; applied in `chat/service.ts`                   |
| No cross-workspace fallback                            | In code | No grounded chunk → refusal (`chat/refusal-guard.ts`)                                                              |
| Upload type, magic-byte and size checks                | In code | `knowledge/parser.ts` (25 MB file, 50 MB text, `%PDF-` check)                                                      |
| Ingestion scanning for hidden text / override patterns | Planned | Not implemented. #23                                                                                               |
| Admin approval per chunk                               | Planned | Not implemented; only release publishing is owner-gated (`agent:publish`). #23                                     |
| Canary-token leak test                                 | Partial | One test (`core/test/security-adversarial.test.ts`); large-scale probing planned: #49                              |
| PII masking of model output                            | Planned | Not implemented. #23                                                                                               |

---

## 6. Public widget, hosted chat and abuse controls

| Control                                        | Status  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| :--------------------------------------------- | :------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Origin allowlist                               | In code | `assertWidgetOriginAllowed` checks `Origin` (or `Referer`) against the agent's domain list (`widget/router.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Signed, expiring visitor tokens                | In code | HMAC-SHA256 with an HKDF key from `BETTER_AUTH_SECRET`, bound to workspace/agent/conversation, 30-day sliding TTL (`widget/visitor-token.ts`, #47)                                                                                                                                                                                                                                                                                                                                                                                            |
| Identified-user verification (HMAC of user id) | In code | Optional. The site signs its user id with a workspace secret; checked in constant time (`widget/identity.ts`). A missing or bad signature is treated as anonymous, not rejected. A conversation linked to a verified user needs the same identity. The signature has no expiry: it stays valid until an admin rotates the secret                                                                                                                                                                                                              |
| Conversation kept on the device                | In code | The widget and the hosted chat keep only the conversation id, its visitor token and the save time in `localStorage`, for up to 30 idle days; someone who only reads can lose access after 15 to 30, because a read renews the token only in the second half of its life. The id alone opens nothing. The widget also keeps a random visitor id (`baynun_vis_<agentId>`) with no expiry; it opens nothing either. Hosted chat has a "New conversation" button that removes it (`widget/src/session.ts`, `agents/lib/hosted-session.ts`, #1025) |
| Server-side history only                       | In code | Client-supplied history is ignored (`security-isolation.test.ts`, BASE-02)                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Rate limits                                    | In code | Global 300/min per IP (fails open); public chat 120/min per IP and 20/min per session, configurable per workspace (fails closed) (`abuse/rate-limiter.ts`, `abuse/service.ts`)                                                                                                                                                                                                                                                                                                                                                                |
| Token limits                                   | In code | Public prompt budget 4,096 tokens (`chat/prompt-budget.ts`); completion cap = agent `maxTokens`, default 1,000 (`chat/service.ts`)                                                                                                                                                                                                                                                                                                                                                                                                            |
| Spend cap                                      | In code | Monthly per-workspace AI spend cap checked before model calls (`abuse/service.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

---

## 7. Webhooks

| Source   | Status  | Controls / evidence                                                                                                                                                         |
| :------- | :------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chatwoot | In code | HMAC, 5-minute replay window, dedup in `webhook_delivery` (`escalation/webhook.ts`, `escalation/chatwoot-adapter.ts`). Scheme match with Chatwoot unverified (BASE-30, #23) |
| WhatsApp | In code | `X-Hub-Signature-256` HMAC; idempotent on `provider_message_id` (`whatsapp/webhook.ts`, `whatsapp/service.ts`)                                                              |
| Billing  | In code | Provider-specific verification in `packages/billing/web/src/providers/*/webhook*` (Moyasar: constant-time `secret_token` compare)                                           |

---

## 8. Supply chain and CI

| Control                            | Status  | Evidence                                                                                                                           |
| :--------------------------------- | :------ | :--------------------------------------------------------------------------------------------------------------------------------- |
| Frozen lockfile                    | In code | `pnpm install --frozen-lockfile` in CI (`tooling/github/setup`)                                                                    |
| Advisory gate on every PR          | In code | `pnpm audit:deps` in `.github/workflows/tests.yml` (`tooling/scripts/src/audit-gate.mjs`)                                          |
| Weekly advisory scan               | In code | `pnpm audit --prod` in `.github/workflows/advisories.yml`                                                                          |
| Dependency updates                 | In code | Renovate (`.github/renovate.json`); Dependabot is not used                                                                         |
| Lint and typecheck on every PR     | In code | `pnpm lint`, `pnpm typecheck` in `.github/workflows/tests.yml`                                                                     |
| Container image vulnerability scan | Planned | Not in CI. #142                                                                                                                    |
| Least-privilege workflow token     | Partial | Most workflows set `permissions:`; `tests.yml`, `e2e-web.yml`, `docker-images.yml` and `publish-db.yml` use the repository default |
| Actions pinned to a commit SHA     | Partial | Some workflows (production deploy, agent, staging scans) are pinned; tests, E2E, staging deploy and image builds use version tags  |
