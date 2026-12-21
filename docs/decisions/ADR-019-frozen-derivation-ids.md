# ADR-019: Frozen Crypto and Protocol Ids

## Status

Accepted (2026-12-05)

## Context

Some brand strings are also inputs to key derivation, hashing or public
embed contracts (audit BASE-20). Renaming them after launch silently breaks
stored data: secrets no longer decrypt, audit chains no longer verify, and
embedded widgets stop reading their config or session.

## Decision

Rename them once to brand ids before any production data exists (#28; renamed
again to `baynun` by the 2026-12-21 amendment below), then freeze them:

- Secrets vault HKDF: `KEY_INFO = "baynun-aes-256-gcm-v1"`,
  `KEY_SALT = "baynun-secrets-vault"` (`packages/api/src/modules/tools/secrets-vault.ts`).
- Audit chain canonical prefix: `baynun-audit-v1:` in
  `packages/api/src/modules/audit/service.ts`.
- Audit chain key labels: `baynun-audit-chain` / `baynun-audit-hmac-sha256-v1` (#48).
- Widget: `window.BaynunWidgetConfig`; storage keys prefixed `baynun` (#27).

Migration `0022` is edited in place rather than followed by a new migration:
Drizzle tracks applied migrations by timestamp, so existing databases do not
re-run it, and its backfill only touches rows with an empty `entry_hash`,
which no database has after `0022`. Its backfill keeps the pre-amendment
prefix (applied migrations are immutable), and its hash differs anyway: since #48 the API uses a keyed HMAC, which SQL cannot compute, so rows
backfilled by `0022` would not verify. On a fresh database there are no such
rows; this only affects databases that held audit rows before `0022`.

## Consequences

- Databases created before this change hold secrets and audit hashes under the
  old labels; reset them (`pnpm services:setup` on a fresh volume).
- The webhook headers (`X-Baynun-*`), the API key prefix (`baynun_`) and the
  auth cookie prefix are public contracts too, renamed with the amendment below.
- Future renames or rotations must add a new versioned id (`-v2`) with a
  migration path, never edit these strings.

## Amendment (2026-12-21, #945): drop the old brand ids

Owner decision: before launch, every remaining old-brand id becomes `baynun`,
with no fallback. No production database exists (#135 is open), so this is the
last free rename. Renamed together:

- The HKDF / HMAC labels above, plus those of the trial identity
  (`baynun-trial-identity`), win-back and unsubscribe email tokens, waitlist
  tokens, widget visitor tokens and mailbox OAuth state (all `baynun-*-v1`).
- The audit export format (`baynun-audit-export-v1`) and the workspace export
  format (`baynun-workspace-export-v1`).
- Public contracts: `X-Baynun-*` webhook headers, `x-baynun-webhook-secret`
  (Freshdesk), `X-Baynun-Signature` (inbound email relay), the `baynun_` API
  key prefix, the `baynun` auth cookie prefix and attribution cookie, the Zid
  webhook username, the widget globals and storage keys.
- SQL: migration `0114` redefines the audit purge flag (`baynun.audit_purge`),
  the automation loop guard (`baynun.automation_chain` / `_root`) and moves the
  demo workspace to `baynun_demo`.

`brand-derivation-constants.test.ts` no longer cross-checks migration `0022`:
its backfill keeps the old prefix and never runs again.

Consequence: a database holding data from before this change must be reset
(vault secrets no longer decrypt, audit chains no longer verify), and issued
API keys, emailed links, sessions and integrator settings must be redone (PR
breaking note). Any later rename needs a versioned id and a migration path.
