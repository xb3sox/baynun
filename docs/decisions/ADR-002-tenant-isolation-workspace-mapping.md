# ADR-002: Tenant Isolation & Workspace Mapping Strategy

## Status

Accepted (Subject to Phase 0 Human Review)

## Context & Purpose

Baynun is a multi-tenant platform where customers configure AI agents, upload confidential knowledge documents, and store customer conversations. A strict tenant boundary is an absolute security requirement to prevent cross-tenant data leakage, IDOR vulnerabilities, or prompt-injection exfiltration. We must decide how Baynun's product-facing "Workspace" concept maps to the database and session architecture.

## Current Repository Capability

TurboStarter Core defines an `organization` entity (`packages/db/src/schema/auth.ts`) with:

- `organization`: `id`, `name`, `slug`, `logo`, `createdAt`, `metadata`.
- `member`: `id`, `organizationId`, `userId`, `role`, `createdAt`.
- Better Auth organization plugin with active session tracking (`activeOrganizationId`).
- RBAC middleware (`enforceMembership`, `enforceOrganizationPermission`).

## Options Considered

1. **Option A: Create a separate `workspaces` table and parallel membership system.**
   - _Pros:_ Decouples naming from TurboStarter "organization".
   - _Cons:_ Duplicates session logic, invitations, role management, and billing bindings; high risk of authorization bypass.
2. **Option B: Database-per-tenant architecture.**
   - _Pros:_ Ultimate isolation at the physical DB layer.
   - _Cons:_ Excessive operational complexity, migration overhead, and cost for staging/MVP.
3. **Option C: Unified Tenancy Mapping (Recommended).**
   - Direct 1:1 mapping: Product "Workspace" is stored in TurboStarter's `organization` table.
   - Every tenant-owned table (`agent`, `knowledge_source`, `document`, `conversation`, `api_key`, `audit_log`) contains a non-nullable `workspace_id` referencing `organization.id` with `onDelete: "cascade"`.
   - Server-side enforcement in Hono middleware (`enforceMembership` on `/:id`) + mandatory scoped-repository query helpers. PostgreSQL Row-Level Security (RLS) is deferred to Phase 4.

## Security Invariants

- Browser-supplied `workspaceId` is NEVER trusted. The server verifies active membership and role in that organization from session tokens.
- Vector retrieval queries MUST include mandatory hard metadata filtering on `workspace_id`.
- File storage paths are prefixed with `${workspace_id}/${agent_id}/...`.

## Evaluation

- **Compatibility:** 100% aligned with Better Auth and TurboStarter Core.
- **Maintenance Status:** Fully native.
- **License:** EULA compliant.
- **Security Implications:** Eliminates split-brain authorization bugs. Defends against IDOR at middleware, repository, and DB layers.
- **Privacy Implications:** Strong isolation ensures GDPR/PDPL compliance regarding tenant boundaries.
- **Cost & Operational Burden:** Low. Single database cluster with partitioned indices.
- **Replacement Path:** Standard PostgreSQL foreign keys; compatible with eventual schema-based or database-based isolation if enterprise scale demands.

## Decision & Recommendation

Adopt **Option C**. All tenant-owned entities in Baynun will reference `organization.id` as `workspace_id`. No duplicate workspace or membership system will be created.

## Required Approval

Human review required prior to Phase 1 implementation.
