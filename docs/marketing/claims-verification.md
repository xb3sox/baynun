# Claims verification (#121)

**Status:** DRAFT for the owner and counsel. An agent made this first pass:
each claim is checked against the code and given a verdict. It does not sign
the #121 checklist and turns no flag on in `apps/web/src/config/claims.ts`.
All five flags stay `false`.

**Verdicts:**

- **PASS**: the code or tests back the claim today.
- **FIXED**: the claim was wrong or overstated, and this PR corrects the copy.
- **OWNER**: only an owner or counsel decision can settle it.

**Surfaces checked:**

- Marketing and billing translations
- `apps/web/src/lib/machine-readable.ts` (`llms.txt`, JSON-LD)
- The compare data, the 6 blog drafts, the published help docs
  (`packages/cms/src/collections/docs`) and the draft legal pages
  (`packages/cms/src/collections/legal`)

Abbreviations:

- M = `packages/i18n/src/translations/{en,ar}/marketing.json`
- B = `packages/i18n/src/translations/{en,ar}/billing.json`
- D = `packages/cms/src/collections/docs/content`
- L = `packages/cms/src/collections/legal/content`

## AI behaviour and Arabic

| ID  | Where                                                        | Claim                                                                         | Evidence                                                                                                                                               | Verdict |
| --- | ------------------------------------------------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| C1  | M `hero.lede`, `proof.items.*`, `trained.*`, `faq.unknown.a` | Answers from your content, can show sources, says so when unsure, hands over  | `packages/api/src/modules/chat/refusal-guard.ts` (+ test); `chat/service.ts` refuses on no grounded chunks and records the question it couldn't answer | PASS    |
| C2  | M `demo.a2`                                                  | "I could not verify that from the available sources."                         | Identical to `DEFAULT_REFUSAL_PHRASE`                                                                                                                  | PASS    |
| C3  | M `faq.items.tone.a`; D `add-knowledge` FAQ                  | "It still answers **only** from your sources"                                 | Overstated: web search (`webSearchEnabled`, off by default), HTTP actions and procedures can answer without the knowledge base                         | FIXED   |
| C4  | M `arabicProof.handoff`                                      | "the agent declines instead of guessing"                                      | The guard exists, but the same section says refusal isn't scored. Now reads "is set up to decline"                                                     | FIXED   |
| C5  | M `arabicProof.title`                                        | "Real test output, not made-up examples"                                      | Its caption says the questions were written for invented businesses, and the block is labelled sample data                                             | FIXED   |
| C6  | M `arabicProof.body/stats/set`                               | Saudi-dialect and MSA questions find the same passage; recall@5               | `apps/web/src/modules/marketing/home/arabic-proof-data.ts` + test, tied to `docs/fixtures`                                                             | PASS    |
| C7  | M `faq.arabic.a`                                             | No published quality measure for each dialect yet                             | Consistent with C6, which measures retrieval only                                                                                                      | PASS    |
| C8  | M `challenge.*`                                              | Live counts per dialect; wrong answers stay visible                           | `apps/web/src/modules/marketing/challenge/scoreboard.ts`, which has a "not started" state                                                              | PASS    |
| C39 | M `demo.*`                                                   | Demo agent in about a minute; the link lasts 14 days; reads public pages only | `packages/api/src/modules/demo/config.ts` (`DEMO_TTL_MS`). "About a minute" hasn't been timed                                                          | PASS    |

#281 removed the landing's proof strip (`proof.items.*`, in C1) and Arabic proof section (`arabicProof.*`, C4–C6), with their strings. Those rows now describe copy that no longer ships.

## Pricing and payments

| ID  | Where                                                                                 | Claim                                                                                | Evidence                                                                                                                                                 | Verdict                                      |
| --- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| C9  | M `hero.trust.*`, `faq.price.a`; B `plan.free.description`                            | Free to start, no card needed                                                        | `packages/billing/shared/src/config/index.ts` (FREE plan, cost 0); `entitlements.ts`                                                                     | PASS                                         |
| C10 | M `pricing.trial`                                                                     | First workspace gets Growth free for 14 days, no card                                | `entitlements.ts` trial; `packages/auth/src/lib/server.ts` `startWorkspaceTrial` (one per user)                                                          | PASS                                         |
| C11 | M `pricing.vatNote`, `period.yearly`; `machine-readable.ts`                           | Prices in riyals plus 15% VAT; yearly = 2 months free                                | `VAT_RATE_BASIS_POINTS = 1500`; `ANNUAL_MONTHS_CHARGED = 10`                                                                                             | PASS                                         |
| C12 | M `pricing.body`, `faq.price.a`; `/pricing` cards + JSON-LD; L terms:17; compare data | Paid plans cost SAR 149 / 449 vs "prices aren't final yet"                           | These contradict each other. `IS_PRICING_PUBLISHED = false` (noindex), yet `/pricing` renders prices and its JSON-LD emits offers; `llms.txt` hides them | OWNER                                        |
| C13 | M `pricing.founding`                                                                  | Founding 50: 50% off for 24 months "with the plan's limits locked as they are today" | The price is locked (`founding_seat.planId`, `moyasar/founding.ts`). The limits are **not**: `PLAN_ENTITLEMENTS` is global, with no snapshot per seat    | FIXED (limits clause removed); OWNER (offer) |
| C14 | B `plan.starter.badge`                                                                | "Most popular" / «الأكثر طلبًا»                                                      | No customers yet (`hasCustomerProof: false`). Now "Recommended" / «ننصح بها»                                                                             | FIXED                                        |
| C15 | B `feature.orderLookup/analytics/appointments`                                        | Shown as paid-plan features                                                          | Appointments: on every plan. Order status: hidden while `orderStatusLive` is off (#1032). Analytics: not gated by plan in code (#1077)                   | FIXED; OWNER (analytics)                     |
| C16 | B `feature.whatsapp`; M `metaFees`                                                    | WhatsApp on plans; Meta fees at cost                                                 | Hidden while `whatsappLive` is off (`plans.ts`, `pricing/page.tsx`)                                                                                      | PASS                                         |
| C33 | D `billing-and-plans` description                                                     | "pay for a plan in SAR"                                                              | `PAID_CHECKOUT_ENABLED = false`, `paymentsLive = false`                                                                                                  | FIXED                                        |
| C34 | L terms:19                                                                            | "Paid plans renew automatically… payment taken in advance"                           | Wrong mechanism: Moyasar renewal is an invoice the customer pays (`moyasar/renewal.ts`); unpaid plans drop to Free                                       | FIXED                                        |
| C36 | L refund-policy; L terms:21-22                                                        | 7-day refund under 20% usage, outage refund, quota grace, 30 days' price notice      | Policy text; not enforced in code                                                                                                                        | OWNER                                        |
| —   | `docs/GO_TO_MARKET.md` §2 (internal)                                                  | Founding-50 "locked for life"                                                        | `FOUNDING_OFFER.months = 24`                                                                                                                             | FIXED                                        |

## WhatsApp and channels

| ID  | Where                                             | Claim                                | Evidence                                                         | Verdict                                                           |
| --- | ------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| C17 | M `faq.whatsapp.a`; compare data                  | WhatsApp not launched yet            | `whatsappLive = false`; `faq-items.test.ts`                      | PASS                                                              |
| C18 | L terms:13; D `connect-whatsapp`; D `salla-store` | WhatsApp described as a live channel | Contradicts `whatsappLive = false`                               | FIXED (terms drop WhatsApp; docs carry a "not launched yet" note) |
| C40 | `machine-readable.ts`                             | "on your website and other channels" | The Telegram channel is published (changelog `telegram-channel`) | PASS                                                              |

## Data, privacy and security

| ID   | Where                                                            | Claim                                                                                               | Evidence                                                                                                                                                                                                                                           | Verdict                                                        |
| ---- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| C19  | M `faq.residency.a`; compare data; blog                          | No hosting inside Saudi Arabia today; region not published                                          | `blog-claims.test.ts` residency guard; `MARKETING_HONESTY.md` ("not claimed: data residency")                                                                                                                                                      | PASS                                                           |
| C20  | D `privacy-and-data`:12,21                                       | "Primary data is hosted in Saudi Arabia (Google Cloud, Dammam)"                                     | Contradicts C19. Only staging is set up in me-central2 (`infra/gcp/README.md`, `deploy-staging.yml`)                                                                                                                                               | FIXED (now matches the landing FAQ)                            |
| C20b | L privacy-policy:58; L DPA:41; L sub-processors:13 (draft legal) | Same Saudi-hosting claim                                                                            | Same as C20                                                                                                                                                                                                                                        | OWNER: is production on me-central2? Then align all four pages |
| C21  | M `faq.pdpl.a`, `security.note`                                  | PDPL review not finished; no compliance badges                                                      | `pdplReviewed = false`; `claims.test.ts`                                                                                                                                                                                                           | PASS                                                           |
| C22  | L privacy-policy, DPA, sub-processors                            | Transfers follow the PDPL; SDAIA notice within 72h; processor notice within 24h                     | Draft; no written legal review in `docs/`                                                                                                                                                                                                          | OWNER (counsel)                                                |
| C23  | L privacy-policy:77; L DPA:33                                    | "Encryption in transit and at rest", staff MFA, vulnerability management                            | `MARKETING_HONESTY.md` lists at-rest encryption as not claimed. Only the secrets vault (AES-256-GCM) is in code. Staff MFA and vulnerability management are unverified                                                                             | FIXED (removed until there is evidence)                        |
| C24  | M `security.controls.*`, `landing.security.items.*`              | Isolation, roles, 2FA, audit log, export, deletion, encrypted keys, widget domain list, rate limits | `apps/web/src/modules/marketing/security/controls.ts` + test (evidence paths in `MARKETING_HONESTY.md`)                                                                                                                                            | PASS (reviewer still pending)                                  |
| C25  | M `faq.export.a`                                                 | Export "one at a time"                                                                              | Understated: the owner can download the workspace's data as one JSON file (`packages/api/src/modules/privacy/router.ts`, `export.ts`; capped per section, no secrets or file contents), so the copy doesn't say \"all\"                            | FIXED                                                          |
| C26  | D `customer-data`, `privacy-and-data`; L privacy-policy          | Retention after 90/180/365 days; erase a contact; workspace export                                  | `privacy/retention.ts` `RETENTION_DAY_OPTIONS`; DB check constraint; `privacy/export.ts`                                                                                                                                                           | PASS                                                           |
| C27  | D `privacy-and-data`; L privacy-policy, DPA, terms               | Deleted from live systems in 30 days and from backups in 90; data exportable 30 days after the end  | No code found for backup expiry or for export after the end                                                                                                                                                                                        | OWNER                                                          |
| C28  | L privacy-policy:54; D `privacy-and-data`:17                     | "our AI provider (OpenAI)", a single provider                                                       | Wrong: `packages/api/src/modules/ai/model-catalog.ts` also offers Anthropic, Google and self-hosted models, and `fallbackChatModel()` resends to the default model when a provider fails. The no-training sentence now names OpenAI only (see C29) | FIXED                                                          |
| C29  | L privacy-policy, DPA, sub-processors; D `privacy-and-data`:10   | AI providers don't train on your data                                                               | No contract on file. OpenAI and Anthropic API terms don't train by default; Google's paid tier must be confirmed (its free tier trains)                                                                                                            | OWNER                                                          |
| C30  | L sub-processors, cookie-policy                                  | Postmark, PostHog, Sentry, Moyasar, …                                                               | Providers are chosen by environment variables; `SUB_PROCESSORS = []` until legal approves                                                                                                                                                          | OWNER                                                          |

## ZATCA, operations and support

| ID  | Where                                    | Claim                                        | Evidence                                                                                                                       | Verdict |
| --- | ---------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------- |
| C31 | L terms:18                               | "We issue ZATCA-compliant tax invoices"      | `zatcaLive = false`; only a phase 1 format invoice exists                                                                      | FIXED   |
| C32 | D `billing-and-plans`                    | "tax invoice (ZATCA phase 1 format)"         | Matches `MARKETING_HONESTY.md`                                                                                                 | PASS    |
| C35 | L terms:58                               | "post incidents on our status page"          | There is no status page in `apps/web/src/config/paths.ts`, and no incident email in code, so the sentence now promises neither | FIXED   |
| C37 | M `contact.description`; D `get-support` | Reply within 4 hours in Saudi business hours | Nothing measures this                                                                                                          | OWNER   |
| C38 | M `waitlist.description`                 | "inviting stores in small batches"           | Sign-up is open: the hero button goes straight to registration                                                                 | OWNER   |

## Owner decisions

1. **Prices (C12):** publish SAR 149 / 449, or hold them. Then align the
   `/pricing` cards, the JSON-LD, the FAQ, the compare page and Terms:17.
2. **Data residency (C20b):** is production on GCP me-central2? That one answer
   updates the privacy policy, the DPA and the sub-processors page.
3. **Founding-50 (C13):** confirm the offer as built: price locked for 24
   months, limits not locked. Or ask for a code change that snapshots the limits
   for each seat. The comment on `FOUNDING_OFFER` in
   `packages/billing/shared/src/config/index.ts` still says the quota is locked;
   align it with the decision.
4. **Plan features (C15):** decided 2026-12-24: appointment requests on every
   plan. Enforcing the rest of the plan table is #1077.
5. **Counsel (C22, C27, C29, C30, C36):** PDPL wording, transfer basis and
   breach timelines; retention and backup periods; no-training terms from each
   AI provider; the final vendor list; refund terms.
6. **Support and availability (C37, C38):** the 4-hour reply target, and a
   waitlist or open sign-up.

## Test gaps (follow-up)

`claims.test.ts` and `blog-claims.test.ts` don't scan
`packages/cms/src/collections/docs/**` or `legal/**`, which is how C18, C20,
C28 and C31 got through. `CLAIM_PATTERNS.hasCustomerProof` doesn't catch
"most popular" / «الأكثر طلبًا» (C14). Both belong in a follow-up issue.

## Sign-off (#121)

- [ ] Owner and counsel reviewed every row above (name, date)
- [ ] Each OWNER item decided, with any copy follow-ups done
- [ ] Flags in `claims.ts` set to match the decisions (all `false` today)
