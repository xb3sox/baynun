# Baynun — GitHub Governance & CI/CD Security

> **Archived 2026-12-22 (#976).** Early draft of merge and CI rules. Replaced by [AGENTS.md](../../AGENTS.md) (workflow and merging), [QUALITY_GATES.md](../QUALITY_GATES.md) (CI gates) and [SECURITY.md](../../SECURITY.md) (supply chain and CI).

Purpose: branch protection, CI/CD and supply-chain security. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review

---

## 1. Branch Protection & Merge Controls

To prevent unauthorized changes and maintain delivery integrity, the default branch (`main`) must be configured with:

1. **Require Pull Request Reviews:**
   - Minimum 1 approving review from designated CODEOWNERS.
   - Dismiss stale pull request approvals when new commits are pushed.
   - Require review from Code Owners before merge.
2. **Require Status Checks to Pass:**
   - `build`
   - `lint`
   - `format`
   - `test`
   - `security-scan`
3. **Restrict Pushes:** Direct pushes to `main` are strictly prohibited.
4. **Require Linear History:** Force squash-and-merge or rebase merging to maintain a clean git history.

---

## 2. Recommended CODEOWNERS Configuration (`.github/CODEOWNERS`)

```
# Default ownership for monorepo
* @xb3sox

# Security, Tenancy & Auth
packages/auth/ @xb3sox
packages/api/src/middleware.ts @xb3sox
SECURITY.md @xb3sox
THREAT_MODEL.md @xb3sox

# Database Schemas & Migrations
packages/db/ @xb3sox
DATA_MODEL.md @xb3sox

# Billing & Entitlements
packages/billing/ @xb3sox

# Public Widget & Embedding
apps/web/public/embed/ @xb3sox
```

---

## 3. GitHub Actions Security & Supply Chain Hardening

1. **Least-Privilege Permissions:** Every workflow must declare top-level minimum permissions:
   ```yaml
   permissions:
     contents: read
   ```
2. **SHA-Pinned Third-Party Actions:** All external GitHub Actions must be pinned to full immutable commit SHAs (e.g. `actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683`) rather than mutable version tags.
3. **Automated Secret Scanning:** Enable GitHub Secret Scanning and push protection to block committed API keys or tokens.
4. **Dependabot & Dependency Review:** Enable automated Dependabot security alerts and PRs for vulnerable dependencies.
