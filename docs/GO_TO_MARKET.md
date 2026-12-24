# Baynun — Go-to-Market Playbook

Purpose: ICP, pricing, launch dates and launch plan (the one place for these facts). Last reviewed: 2026-12-15.

**Status:** DRAFT. The owner approves it in #351. Prices are pending #350, and every public claim is pending #121.
**Dates:** launch 2027-01-26 as a paid, invite-only beta (the only beta) sold by Brngt LLC on Stripe (#839) · Ramadan starts ~2027-02-08.

## 1. ICP and positioning

|                    |                                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| **Primary ICP**    | KSA e-commerce stores on Salla or Zid, 1–20 staff. Customers write on WhatsApp in Saudi dialect.                                  |
| **Secondary ICP**  | Service businesses (clinics, salons) that need appointment booking and lead capture.                                              |
| **Pain**           | Same questions all night ("where is my order?", returns, sizes). Missed messages mean lost sales. Generic bots answer wrongly.    |
| **Promise**        | Arabic answers grounded in your store's own pages, with the source shown. When it doesn't know, it says so and hands over to you. |
| **One-liner (AR)** | يرد على عملائك بالعربي من محتوى متجرك، ويحوّل لك إذا ما عرف.                                                                      |
| **One-liner (EN)** | Your store's Arabic support agent: answers from your own content, hands over when unsure.                                         |

**Objections**

| Objection                       | Answer                                                                                         |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| "AI makes things up"            | Every answer shows its source. If there is no source, the agent refuses and hands over to you. |
| "My customers write in dialect" | The dialect challenge (§4) and the Arabic proof section show it working.                       |
| "Setup is hard"                 | Your demo bot is already built from your store's pages. Going live takes one click.            |
| "Price"                         | Free plan; SAR pricing; no Meta markup; quota with a soft cap.                                 |
| "Where is my data?"             | Only the claims approved in #121.                                                              |

## 2. Pricing

- Free / Starter SAR 149 / Growth SAR 449 (decided in #350, 2026-12-06). At launch each plan also has a USD price for visitors outside Saudi Arabia (#839, 2026-12-15). The plan is a conversation quota with a soft cap (#106).
- Starter is sold on its limits: 500 conversations a month and 5 members. Appointment requests are on every plan (#1032, 2026-12-24).
- **Founding-50:** the first 50 stores that sign before 2027-02-01 get 50% off for 24 months (`FOUNDING_OFFER` in `packages/billing/shared/src/config/index.ts`).
- Show the VAT treatment clearly on the pricing page (#115).

## 3. Sales: outreach with a demo bot

1. **List:** 200 Salla/Zid stores. Use public sources only: the Salla store directory, Instagram bios, agency portfolios.
2. **Build:** create a demo agent from each store's public pages (FAQ, shipping, returns).
3. **Send:** one message with the live demo link: "سويت لمتجرك مساعد يرد على عملائك — جرّبه".
4. **Follow up:** once after 3 days, then stop.
5. **Convert:** 15-minute call, then Founding-50 offer, then live on WhatsApp or the widget the same day.

**Rules:** only contact business accounts the store has made public. Contact each store at most twice. Honour opt-outs at once. Store no personal data beyond business contact details (PDPL).
**Design partners:** messages, offer, onboarding call and check-in in [sales/design-partner-kit.md](./sales/design-partner-kit.md) (#840).
**Funnel targets:** 200 contacted → 60 try the demo → 20 calls → 3–5 design partners (#131) by launch (Jan 26).

## 4. Marketing ($0 budget)

| Tactic                     | What                                                                                                                           | When             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| **Dialect challenge**      | The public tries to break the bot in Najdi, Hijazi and Arabizi on X. Publish a live scoreboard of answered, refused and wrong. | Launch week      |
| **"Ramadan-ready in 48h"** | Concierge setup plus a ready template pack: Eid shipping cutoffs, Ramadan hours, returns, gift wrapping.                       | Jan 5 → Feb 1    |
| **Night-shift pitch**      | "Answers your customers from 10pm to 3am, after taraweeh."                                                                     | All channels     |
| **Salla App Store**        | Listing (#99), plus reviews from design partners.                                                                              | Submit by Dec 31 |
| **Agency resellers**       | Salla designers and agencies get a 20% recurring revenue share and a co-branded demo.                                          | From launch      |
| **Proof content**          | 2 posts (AR/EN): "the store support we automated" and "why our bot says I don't know".                                         | Launch week      |

Post by post, 2027-01-05 → 2027-02-04: [marketing/launch-calendar.md](./marketing/launch-calendar.md) (#507).

## 5. Launch runbook (2027-01-26)

- **T-7:** #142 go-live checklist green. Status page live. Help center (#353) live. KPI dashboard (#352) live.
- **T-3:** Salla listing approved, or the fallback (widget + WhatsApp) is ready. Scoreboard page tested.
- **T-0 morning (KSA):**
  - Announce on X and LinkedIn in Arabic.
  - Partners and agencies repost.
  - Email the waitlist the beta invites. Sign-up stays invite-only until `AUTH_INVITE_ONLY=false` ([OPERATIONS](./OPERATIONS.md) section 4).
  - Start the dialect challenge.
- **T-0 → T+7:** same-day fixes. Support replies within 4h. Daily KPI check.
- **Product Hunt:** optional, any later Tuesday. The audience is not the ICP.

## 6. Operations

| Area             | Setup                                                                   | Issue          |
| ---------------- | ----------------------------------------------------------------------- | -------------- |
| Payments         | Stripe via Brngt LLC, SAR and USD; Moyasar, mada and ZATCA after launch | #839, #72, #73 |
| Support          | Help center + Baynun-run inbox, first reply < 4h                        | #353           |
| Onboarding       | Lifecycle emails                                                        | #127           |
| Analytics        | Activation funnel + KPIs                                                | #352           |
| Infra/monitoring | Backups, alerts, load test, status page                                 | #142           |
| Legal            | Privacy, ToS, refund, DPA                                               | #118, #121     |

## 7. KPIs

| KPI                                        | Jan 26 (beta) | Mar 31 |
| ------------------------------------------ | ------------- | ------ |
| Design partners live                       | 3–5           | —      |
| Stores connected                           | 15            | 60     |
| Activation (first cited answer within 24h) | 40%           | 50%    |
| Paying stores                              | 5             | 30     |
| MRR                                        | —             | SAR 5k |

## 8. Risks

| Risk                                    | Mitigation                                                           |
| --------------------------------------- | -------------------------------------------------------------------- |
| Owner decisions slip (#135, #136, #350) | The agent drafts each one; the owner only picks                      |
| Salla review delay                      | Widget + WhatsApp work without the app                               |
| Price below LLM cost                    | Margin check in #350; quota cap #106                                 |
| Legal not ready                         | Invite-only beta under a pilot agreement                             |
| Wrong answer goes viral                 | Strict refusal, Arabic eval gate, scoreboard shows refusals honestly |
| Launch slips                            | Next window 2027-03-22 (after Eid)                                   |
