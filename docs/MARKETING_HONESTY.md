# Marketing honesty: claims registry

Marketing copy states only what the product can back today. Each claim that
could be wrong has one flag in `apps/web/src/config/claims.ts`. The landing,
the pricing page and the landing's structured data (JSON-LD) read the same
flag, so flipping it changes all three together.

## Rules

- A flag stays `false` until its evidence below exists and is linked in the PR
  that turns it on. Turning a flag on is an owner decision.
- Copy that states a claim lives only in that key's `Live` variant (for
  example `landing.pricing.bodyLive`) and renders through `claimKey(key, flag)`.
  The default key is the honest "not yet" wording.
- `CLAIM_PATTERNS` in `claims.ts` lists the wording each claim implies.
  `apps/web/src/config/claims.test.ts` fails if any marketing string that can
  render while a flag is off matches that flag's wording, in Arabic or English.
- No compliance badges, certifications or "compliant" wording without the
  evidence below. Until then say only "Designed with privacy controls".

## Do not use

Never state these until the reason below is resolved and the owner approves
the claim (#121). Only PDPL wording has a flag (`pdplReviewed`):

| Claim                                      | Why not                                                          |
| ------------------------------------------ | ---------------------------------------------------------------- |
| PII masking or scrubbing                   | Not built (#23)                                                  |
| Ingestion scanning for poisoned documents  | Not built (#23)                                                  |
| Dedicated vector partition per customer    | Not built; vectors share one pgvector index with a tenant filter |
| How model providers use data               | Unverified until provider DPAs are reviewed (#136)               |
| GDPR, PDPL or SOC 2 badges, or "compliant" | Needs legal review (#118) and, for SOC 2, a completed audit      |

## Claims and evidence

| Claim (flag)       | Default | What it unlocks                                                                                                                                     | Evidence required to turn it on                                                                              | Evidence today                                                                                                      |
| ------------------ | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `whatsappLive`     | `false` | WhatsApp answer in the landing questions (page and JSON-LD); WhatsApp fee note on `/pricing`                                                        | WhatsApp Business channel enabled in production for customers, end to end (connect, receive, reply) verified | None: the landing says WhatsApp hasn't launched                                                                     |
| `pricesPublished`  | `true`  | Plan prices (SAR, before VAT, with VAT shown) and the Founding-50 line on `/pricing`; prices in `/pricing.json` and `/llms.txt`; `/pricing` indexed | Owner approval of the prices (#121) and the margin check (#350)                                              | Owner approved SAR 149 / 449 a month on 2026-12-16 (#121); catalog in `packages/billing/shared/src/config/index.ts` |
| `paymentsLive`     | `false` | Pricing copy that says customers pay online (landing prices, pricing page, meta)                                                                    | Published prices (`pricesPublished`) and a live payment provider taking real payments in production          | None: `PAID_CHECKOUT_ENABLED = false`; paid plans start through sales ("Talk to us")                                |
| `zatcaLive`        | `false` | Any ZATCA / e-invoicing wording (no copy uses it yet)                                                                                               | ZATCA e-invoicing (Fatoora) integration live and onboarded for production                                    | None: only a phase 1 format tax invoice exists in the dashboard; no marketing claim is made about it                |
| `pdplReviewed`     | `false` | Any wording about a PDPL review of personal-data handling (no copy uses it now)                                                                     | A written legal review of personal-data handling against the Saudi PDPL, filed under `docs/`                 | None                                                                                                                |
| `hasCustomerProof` | `false` | Any customer logos, quotes, ratings or usage numbers (none exist yet)                                                                               | Real customers' written consent to be named, and the quote, logo or number on file                           | None: the landing shows no customers and labels its examples as sample data                                         |
| `dataResidency`    | `false` | Any hosting country or region in marketing, help or legal copy                                                                                      | Production and backups confirmed in the named location (#121)                                                | One exception: the approved beta agreement wording (see below). The legal drafts, hidden, still say unpublished     |
| `orderStatusLive`  | `false` | "Salla order status" on the Starter and Growth plan cards, the plan comparison and the billing page                                                 | The Salla app live for customers (#98), order status answered from a real store end to end                   | None: the Salla app is not live for customers                                                                       |

## Prices without online payment (#121)

- Prices may be public while `paymentsLive` is `false`. Paid-plan CTAs then
  say "Talk to us" / «تواصل معنا», never "pay online"; the free plan's CTA
  is "Request an invite" / «اطلب دعوة» (`/pricing`: «اطلب دعوة للانضمام»). `/llms.txt` says online payment isn't open yet, and
  `/pricing.json` sets `onlinePayment: false`.
- Every price is shown before VAT, with the VAT-inclusive amount and the
  VAT note beside it.
- Founding 50 wording matches `FOUNDING_OFFER`: 50% off for the first 50
  stores that start a paid plan before 2027-02-01, price locked for 24
  months, plan limits not locked. It says a store asks for its seat before
  it pays (#1033). `claims.test.ts` checks both languages.

## Adding a claim

1. Add the flag to `Claims` and `claims` (off), its wording to `CLAIM_PATTERNS`,
   and its keys to `CLAIM_KEYS`.
2. Add `<key>Live` next to `<key>` in both `ar` and `en` marketing translations.
3. Render with `t(claimKey("<key>", claims.<flag>))`.
4. Add a row to the table above.

## Beta gating flags (#849)

Owner decisions (2026-12-15) for the invite-only beta: the product and the
site say the same thing. Two feature flags in `@workspace/flags`
(`packages/flags/shared/src/env.ts`) gate what the beta must not show. Both are
**off** by default. Nothing is deleted; turning a flag on brings it back.

| Rule                                                                                                                                                                    | Flag (`Flag.*`)                         | Turn on with                               | Turn on only when                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------ |
| **WhatsApp:** the dashboard shows WhatsApp as "Coming soon" (AR «قريبًا»), as the landing does. No connect flow.                                                        | `WHATSAPP_CONNECT` (`whatsapp-connect`) | `NEXT_PUBLIC_FLAG_WHATSAPP_CONNECT="true"` | Meta has verified Brngt LLC (#68) and the real-number test passed (#140) |
| **Competitors:** no competitor is named. Compare and alternatives pages and posts that name a competitor return 404 and stay out of the sitemap, nav, footer and links. | `COMPETITOR_PAGES` (`competitor-pages`) | `NEXT_PUBLIC_FLAG_COMPETITOR_PAGES="true"` | Counsel has approved the comparative wording (#124)                      |

What each flag gates while off:

- `WHATSAPP_CONNECT`: the WhatsApp card's connect button, connection list,
  campaigns, stuck and event sends, the simulator and both sheets
  (`settings/channels`); the WhatsApp setup step on the home page; the
  WhatsApp connect step on an agent's deploy page. The API rejects every
  WhatsApp write under `/api/organizations/:id/whatsapp` with 404
  (`packages/api/src/modules/whatsapp/beta-gate.ts`); reads stay open.
- `COMPETITOR_PAGES`: `/compare/*` and `/alternatives/*` (the proxy answers
  them with the locale's 404, `apps/web/src/lib/gated-paths.ts`; the pages
  also 404 with no static params, so no JSON-LD) and the blog posts listed under
  `CollectionType.BLOG` in `apps/web/src/lib/flagged-content.ts` (no page, list
  entry, hreflang or sitemap URL).

How to turn a flag on:

1. Link the evidence above in the PR (owner decision).
2. Set the variable to `"true"` in the deploy environment. It is read at
   **build time** (Next.js inlines `NEXT_PUBLIC_*`), so redeploy with a fresh
   build. Any other value, or no value, is off.

Tests: `apps/web/src/config/comparisons.test.ts` (both states, and every blog
post that names a competitor is gated), `packages/api/src/modules/whatsapp/beta-gate.test.ts`,
and the e2e `apps/web/e2e/specs/beta-gating.spec.ts`, which scans the AR and EN
marketing routes of the build for the names listed in
`docs/marketing/competitor-naming-review.md` ("Names checked").

## Security page (`/security`, #120)

Source of truth: `apps/web/src/modules/marketing/security/controls.ts`. The
evidence below is internal and never rendered. `controls.test.ts` fails if a
control is missing here, if a listed path does not exist, or if the page copy
uses compliance wording.

| Control     | Public claim (en)                                        | Evidence                                                                                                                                                | Reviewed by |
| ----------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `isolation` | One workspace's data can't be opened from another        | `packages/api/src/middleware.ts` (`enforceMembership`), `packages/api/src/test/security-isolation.test.ts`                                              | pending     |
| `roles`     | Member, admin and owner roles with different permissions | `packages/auth/src/rbac/roles.ts`, `packages/auth/src/rbac/test/roles.test.ts`                                                                          | pending     |
| `twoFactor` | Users can turn on two-factor sign-in (authenticator app) | `packages/auth/src/server.ts` (`twoFactor()`), `apps/web/e2e/specs/auth.fields.spec.ts`                                                                 | pending     |
| `audit`     | Sensitive workspace actions are written to an audit log  | `packages/api/src/modules/audit/service.ts`, `packages/db/src/schema/operations.ts` (`audit_event`), `packages/api/src/test/inbox-module.test.ts`       | pending     |
| `export`    | Conversations can be exported as JSON or CSV             | `packages/api/src/modules/inbox/export-format.ts`, `packages/api/src/modules/inbox/export-format.test.ts`, `packages/api/src/test/inbox-module.test.ts` | pending     |
| `deletion`  | Users can delete their account; sources can be removed   | `packages/auth/src/server.ts` (`deleteUser`), `packages/auth/src/hooks/user/delete.ts`, `packages/api/src/modules/knowledge/router.ts` (delete source)  | pending     |
| `secrets`   | API keys given to agent tools are stored encrypted       | `packages/api/src/modules/tools/secrets-vault.ts` (AES-256-GCM), `packages/api/src/test/phase-2-slice-3b.test.ts`                                       | pending     |

Not claimed (no evidence yet): encryption of all data at rest, data residency,
penetration tests, uptime SLAs, any certification.

Data residency: owner decision 2026-12-19 (#121, #911). Marketing, help and
legal copy and the support replies in `docs/runbooks` (#1034) name no hosting
country or region until production and backups are confirmed. One exception,
from the approved beta agreement (#118, #910): the help page
`privacy-and-data`, the launch blog, the Chatbase comparison, the support
reply on data location and the agreement may say the app is hosted in Ireland and not in Saudi Arabia
(`apps/web/src/config/approved-hosting.ts`).
`apps/web/src/config/claims.test.ts` fails on any other hosting-location claim
while `dataResidency` is off.

## Sub-processors

The `/security` sub-processor section reads `SUB_PROCESSORS` in the same
config file. It is empty until legal approves the list; the page shows a
placeholder and links to the beta agreement until the `legal/sub-processors`
page is published.
