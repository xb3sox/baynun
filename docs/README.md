# Docs index

Purpose: every doc in the repo in one table, so the owner and agents find the one current answer fast. Last reviewed: 2026-12-22.

- **Status:** `current` = true today, kept up to date · `reference` = background or a point-in-time review, read with care · `archived` = historical, in [`archive/`](./archive/), with a banner naming what replaced it.
- **Owner:** `Owner` = the product owner decides and approves · `Eng` = kept true by whoever changes the code (agents included).
- **Decisions** live in [DECISIONS.md](./DECISIONS.md) (one dated line each). Where two docs disagree, the decisions log and the linked issue comment win.
- Links are checked by `pnpm lint` (`tooling/scripts/src/doc-links.mjs`).

## Product

| File                                                       | Purpose                                                          | Owner | Status    |
| ---------------------------------------------------------- | ---------------------------------------------------------------- | ----- | --------- |
| [PRD.md](../PRD.md)                                        | Product requirements: users, scope, success metrics              | Owner | current   |
| [ROADMAP.md](../ROADMAP.md)                                | Phases and milestones; live priority is the GitHub Project board | Owner | reference |
| [LAUNCH.md](./LAUNCH.md) · [mockups](./launch/directions/) | Launch readiness, scope, order, risks and open owner decisions   | Owner | current   |
| [DECISIONS.md](./DECISIONS.md)                             | Dated log of owner decisions and ADRs                            | Owner | current   |
| [DESIGN.md](./DESIGN.md)                                   | How the look is built in code: files, tokens, components         | Eng   | current   |
| [BRAND.md](./BRAND.md)                                     | Brand guide: message, voice, terms, colour, type, imagery        | Owner | current   |
| [i18n glossary](../packages/i18n/GLOSSARY.md)              | EN ⇄ AR UI terms and the `i18n:check` guard                      | Eng   | current   |
| [design/product-video.md](./design/product-video.md)       | Product video storyboard and recording rules                     | Owner | current   |

## Engineering

| File                                                                                                | Purpose                                                     | Owner | Status    |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----- | --------- |
| [README.md](../README.md)                                                                           | Getting started: install, local services, seed logins       | Eng   | current   |
| [AGENTS.md](../AGENTS.md) · [CLAUDE.md](../CLAUDE.md) · [apps/web/AGENTS.md](../apps/web/AGENTS.md) | Rules and workflow for AI agents                            | Owner | current   |
| [CONTRIBUTING.md](../CONTRIBUTING.md)                                                               | Guide for human contributors                                | Eng   | current   |
| [ARCHITECTURE.md](../ARCHITECTURE.md)                                                               | Architecture, boundaries and the reasons behind them        | Eng   | current   |
| [DATA_MODEL.md](../DATA_MODEL.md)                                                                   | Data model rules and schema conventions                     | Eng   | current   |
| [THREAT_MODEL.md](../THREAT_MODEL.md)                                                               | Attack surfaces and the controls in code                    | Eng   | current   |
| [SECURITY.md](../SECURITY.md)                                                                       | Security policy, reporting and controls                     | Eng   | current   |
| [TESTING.md](../TESTING.md)                                                                         | Test layers, where tests live and how evals run             | Eng   | current   |
| [QUALITY_GATES.md](./QUALITY_GATES.md)                                                              | CI gates and measured baselines                             | Eng   | current   |
| [API.md](./API.md) · [api/public-v1.yaml](./api/public-v1.yaml)                                     | REST and streaming API; public v1 OpenAPI spec              | Eng   | current   |
| [CONTRACTS.md](./CONTRACTS.md)                                                                      | Adapter interfaces the product owns                         | Eng   | current   |
| [DEPENDENCY_AND_LICENSE_REVIEW.md](./DEPENDENCY_AND_LICENSE_REVIEW.md)                              | Stack choices and license checks                            | Eng   | reference |
| [decisions/](./decisions/)                                                                          | ADR-001 … ADR-022, listed in [DECISIONS.md](./DECISIONS.md) | Eng   | current   |
| [fixtures/README.md](./fixtures/README.md)                                                          | Evaluation fixtures and how to run them                     | Eng   | current   |
| [apps/web/widget/README.md](../apps/web/widget/README.md)                                           | Embeddable chat widget: install and identity                | Eng   | current   |
| [apps/zapier/README.md](../apps/zapier/README.md)                                                   | Zapier integration                                          | Eng   | current   |
| [CHANGELOG.md](../CHANGELOG.md)                                                                     | Change history                                              | Eng   | reference |

## Operations

| File                                                                                     | Purpose                                               | Owner | Status  |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----- | ------- |
| [runbooks/go-live.md](./runbooks/go-live.md)                                             | Launch gate: every check, who does it, evidence       | Owner | current |
| [runbooks/deploy.md](./runbooks/deploy.md)                                               | Build, migrate, start, check and roll back a release  | Eng   | current |
| [runbooks/supabase-vercel.md](./runbooks/supabase-vercel.md)                             | Supabase + Vercel hosting setup (#135)                | Owner | current |
| [infra/gcp/README.md](../infra/gcp/README.md)                                            | Terraform for Google Cloud me-central2                | Eng   | current |
| [OPERATIONS.md](./OPERATIONS.md)                                                         | Telemetry, settings, invoices, cost and margin alerts | Eng   | current |
| [BACKUP_AND_RESTORE.md](./BACKUP_AND_RESTORE.md)                                         | Backups and restore drills                            | Eng   | current |
| [runbooks/incident-response.md](./runbooks/incident-response.md)                         | Severity levels, triage, customer messages            | Owner | current |
| [runbooks/support-playbook.md](./runbooks/support-playbook.md)                           | Support replies, refunds and escalation               | Owner | current |
| [runbooks/email-dns.md](./runbooks/email-dns.md)                                         | SPF, DKIM and DMARC setup                             | Eng   | current |
| [runbooks/live-evals-bake-off.md](./runbooks/live-evals-bake-off.md)                     | Run the capped live evals per chat provider (#136)    | Owner | current |
| [runbooks/embedding-dimension-migration.md](./runbooks/embedding-dimension-migration.md) | Changing the embedding model or dimension             | Eng   | current |
| [audit/07-security-register.md](./audit/07-security-register.md)                         | Security findings register (go-live G12)              | Eng   | current |
| [whatsapp-app-review.md](./whatsapp-app-review.md)                                       | Meta app-review package for WhatsApp                  | Owner | current |
| [whatsapp-templates.md](./whatsapp-templates.md)                                         | WhatsApp message templates and approval status        | Owner | current |

## Go-to-market

| File                                                                             | Purpose                                                 | Owner | Status    |
| -------------------------------------------------------------------------------- | ------------------------------------------------------- | ----- | --------- |
| [GO_TO_MARKET.md](./GO_TO_MARKET.md)                                             | ICP, pricing, launch dates and plan (keeps these facts) | Owner | current   |
| [MARKETING_HONESTY.md](./MARKETING_HONESTY.md)                                   | Claims registry: what marketing may say                 | Owner | current   |
| [marketing/claims-verification.md](./marketing/claims-verification.md)           | Every public claim checked against the code             | Owner | current   |
| [marketing/launch-calendar.md](./marketing/launch-calendar.md)                   | Launch social posts, day by day                         | Owner | current   |
| [marketing/blog-arabic-review.md](./marketing/blog-arabic-review.md)             | Arabic review checklist for the launch blog posts       | Owner | reference |
| [marketing/competitor-naming-review.md](./marketing/competitor-naming-review.md) | Rules for naming competitors                            | Owner | reference |
| [sales/README.md](./sales/README.md)                                             | Sales kit: how to sell and track outreach               | Owner | current   |
| [sales/one-pager.md](./sales/one-pager.md)                                       | AR/EN one-pager for prospects                           | Owner | current   |
| [sales/demo-call.md](./sales/demo-call.md)                                       | 15-minute demo call script                              | Owner | current   |
| [sales/design-partner-kit.md](./sales/design-partner-kit.md)                     | Design-partner messages, offer and onboarding (#840)    | Owner | current   |
| [plans/voice-minute-cost.md](./plans/voice-minute-cost.md)                       | Voice minute cost and plan limits proposal (#903)       | Owner | reference |

## Legal & privacy

Legal page texts live in `packages/cms` (not listed here).

| File                                                             | Purpose                                            | Owner | Status  |
| ---------------------------------------------------------------- | -------------------------------------------------- | ----- | ------- |
| [PRIVACY_AND_DATA_LIFECYCLE.md](./PRIVACY_AND_DATA_LIFECYCLE.md) | Data classes, retention and deletion policy        | Owner | current |
| [data-map.md](./data-map.md)                                     | Personal-data stores, retention and deletion paths | Eng   | current |
| [LICENSE.md](../LICENSE.md)                                      | License terms                                      | Owner | current |

## Archived

| File                                                                                                                                                                                   | Purpose                                        | Replaced by                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------- |
| [archive/AUDIT.md](./archive/AUDIT.md) and [archive/audit/](./archive/audit/) (01–06)                                                                                                  | Pre-launch audit, 2026-11-29                   | GitHub issues, the security register, DECISIONS.md |
| [archive/reports/](./archive/reports/)                                                                                                                                                 | Project-start gap analysis and repo assessment | GitHub issues and the board                        |
| [archive/plans/PHASE_1_PLAN.md](./archive/plans/PHASE_1_PLAN.md)                                                                                                                       | Phase 1 build plan                             | The board and ROADMAP.md                           |
| [archive/design/audit-2026-12.md](./archive/design/audit-2026-12.md)                                                                                                                   | Design review and three directions, 2026-12-11 | DESIGN.md and BRAND.md                             |
| [archive/i18n/GLOSSARY.md](./archive/i18n/GLOSSARY.md)                                                                                                                                 | Older copy of the UI glossary                  | packages/i18n/GLOSSARY.md                          |
| [archive/DEFINITION_OF_DONE.md](./archive/DEFINITION_OF_DONE.md), [archive/VERIFICATION.md](./archive/VERIFICATION.md), [archive/GITHUB_GOVERNANCE.md](./archive/GITHUB_GOVERNANCE.md) | Early done, evidence and merge rules           | AGENTS.md, QUALITY_GATES.md, SECURITY.md           |
| [archive/FEATURE_MATRIX.md](./archive/FEATURE_MATRIX.md), [archive/JOURNEYS.md](./archive/JOURNEYS.md), [archive/UX_SPEC.md](./archive/UX_SPEC.md)                                     | Phase 0/1 scope, journeys and screens          | PRD.md, DESIGN.md and the board                    |
| [archive/LANDING_PAGE_AND_MARKETING.md](./archive/LANDING_PAGE_AND_MARKETING.md)                                                                                                       | Early landing page and positioning proposal    | BRAND.md, GO_TO_MARKET.md, MARKETING_HONESTY.md    |
| [archive/plans/BACKLOG.md](./archive/plans/BACKLOG.md), old issue template                                                                                                             | Proposed phase 2–4 backlog                     | The GitHub Project board                           |
| [archive/DEPLOYMENT.md](./archive/DEPLOYMENT.md)                                                                                                                                       | Deployment pointer page                        | runbooks/deploy.md and runbooks/supabase-vercel.md |
