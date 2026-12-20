# ADR-019: Frozen Crypto and Protocol Ids

## Status

Accepted (2026-12-05)

## Context

Some brand strings are also inputs to key derivation, hashing or public
embed contracts (audit BASE-20). Renaming them after launch silently breaks
stored data: secrets no longer decrypt, audit chains no longer verify, and
embedded widgets stop reading their config or session.

## Decision

Rename them once to `wasil` ids before any production data exists (#28), then
freeze them:

- Secrets vault HKDF: `KEY_INFO = "wasil-aes-256-gcm-v1"`,
  `KEY_SALT = "wasil-secrets-vault"` (`packages/api/src/modules/tools/secrets-vault.ts`).
- Audit chain canonical prefix: `wasil-audit-v1:` in
  `packages/api/src/modules/audit/service.ts` and migration `0022` backfill.
- Audit chain key labels: `wasil-audit-chain` / `wasil-audit-hmac-sha256-v1` (#48).
- Widget: `window.WasilWidgetConfig`; storage keys prefixed `wasil` (#27).

Migration `0022` is edited in place rather than followed by a new migration:
Drizzle tracks applied migrations by timestamp, so existing databases do not
re-run it, and its backfill only touches rows with an empty `entry_hash`,
which no database has after `0022`. A test
(`packages/api/src/test/brand-derivation-constants.test.ts`) keeps the API and
the migration on the same prefix. The prefix matches, but the hash function does
not: since #48 the API uses a keyed HMAC, which SQL cannot compute, so rows
backfilled by `0022` would not verify. On a fresh database there are no such
rows; this only affects databases that held audit rows before `0022`.

## Consequences

- Databases created before this change hold secrets and audit hashes under the
  old labels; reset them (`pnpm services:setup` on a fresh volume).
- The rename to Baynun (#826, #945) keeps every id above, the webhook headers
  (`X-Wasil-*`), the API key prefix (`wasil_`) and the auth cookie prefix.
- Future renames or rotations must add a new versioned id (`-v2`) with a
  migration path, never edit these strings.
