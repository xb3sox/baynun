# Baynun — Go-to-Market Playbook

Purpose: ICP, pricing, launch dates and launch plan (the one place for these facts). Last reviewed: 2026-12-24.

**Status:** DRAFT; the owner approves the full plan in #351. **Approved on 2026-12-24:** the message, the audience, invited sign-up and what Starter offers (#1055). Every public claim still needs written approval in #121.
**Dates:** launch 2027-01-26 as a paid, invite-only beta (the only beta) sold by Brngt LLC on Stripe (#839) · Ramadan starts ~2027-02-08.

## 1. ICP and positioning

|                    |                                                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Who**            | Owners of Saudi businesses with 1 to 20 people whose customers already use their website.                                                                       |
| **First invites**  | Online stores, then salons and other service businesses.                                                                                                        |
| **Later**          | Clinics, once counsel has answered. Stores that depend on Salla, Zid or WhatsApp, once those work.                                                              |
| **Pain**           | The same questions every day, contact details lost in chats, and no clear view of who is waiting.                                                               |
| **Message**        | Headline, promise and proof: [BRAND.md §1.2](./BRAND.md#12-message). What we never say: [§2](./BRAND.md#2-never-say).                                           |
| **One-liner (AR)** | بَيْنُون وكيل ذكي على موقعك، يجيب عملاءك ويسجّل طلبات مواعيدهم، وفريقك يؤكدها ويكمل معهم.                                                                       |
| **One-liner (EN)** | An AI agent for your website. It answers from the information you add, can save contact details and take appointment requests, and your team confirms each one. |

**Objections**

| Objection                       | Answer                                                                                                                                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "AI makes things up"            | It can get something wrong. It answers from what you add, and it is set up to say when it finds no answer. Test it with your customers' questions; your team can take over at any time. |
| "My customers write in dialect" | We have not published a dialect measure. Try it with your customers' own words.                                                                                                         |
| "Setup is hard"                 | Add your pages, files and common questions, test the agent, then add it to your site.                                                                                                   |
| "Price"                         | Free plan, and prices in riyals before VAT.                                                                                                                                             |
| "Does it work on WhatsApp?"     | Not at the moment. It works on your website and through a chat link.                                                                                                                    |
| "Where is my data?"             | Only the claims approved in #121.                                                                                                                                                       |

## 2. Pricing

- Free / Starter SAR 149 / Growth SAR 449 (decided in #350, 2026-12-06). At launch each plan also has a USD price for visitors outside Saudi Arabia (#839, 2026-12-15). The plan is a conversation quota with a soft cap (#106).
- **Sign-up:** invited people only; everyone else joins the waitlist.
- **Starter:** its limits are the offer, 500 conversations a month and 5 members. It does not include Salla order status.
- **Appointment requests** are on every plan (#1032).
- **Founding-50:** the first 50 stores that sign before 2027-02-01 get 50% off for 24 months. The owner grants each seat by hand to an invited store ([how](./OPERATIONS.md#4-production-configuration)) (`FOUNDING_OFFER` in `packages/billing/shared/src/config/index.ts`).
- Show the VAT treatment clearly on the pricing page (#115).

## 3. Sales: outreach with a demo agent

> Sections 3 to 5 were written for Salla, Zid and WhatsApp stores. Where a step depends on one of them, it waits until that works. Launch invites follow §1.

1. **List:** 200 online stores with their own website, then salons and other service businesses. Use public sources only: store directories, Instagram bios, agency portfolios.
2. **Build:** create a demo agent from each store's public pages (FAQ, shipping, returns).
3. **Send:** one message with the live demo link: "جهّزنا لمتجرك وكيلًا ذكيًا يردّ من صفحات موقعك. جرّبه بأسئلة عملائك."
4. **Follow up:** once after 3 days, then stop.
5. **Convert:** 15-minute call, then Founding-50 offer, then live on their website.

**Rules:** only contact business accounts the store has made public. Contact each store at most twice. Honour opt-outs at once. Store no personal data beyond business contact details (PDPL).
**Design partners:** messages, offer, onboarding call and check-in in [sales/design-partner-kit.md](./sales/design-partner-kit.md) (#840).
**Funnel targets:** 200 contacted → 60 try the demo → 20 calls → 3–5 design partners (#131) by launch (Jan 26).

## 4. Marketing ($0 budget)

| Tactic                     | What                                                                                                                             | When             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **Dialect challenge**      | The public tries to break the agent in Najdi, Hijazi and Arabizi on X. Publish a live scoreboard of answered, refused and wrong. | Launch week      |
| **"Ramadan-ready in 48h"** | Concierge setup plus a ready template pack: Eid shipping cutoffs, Ramadan hours, returns, gift wrapping.                         | Jan 5 → Feb 1    |
| **Night-shift pitch**      | On hold: it reads as a 24/7 promise ([BRAND.md §2](./BRAND.md#2-never-say)).                                                     | All channels     |
| **Salla App Store**        | Listing (#99), plus reviews from design partners.                                                                                | Submit by Dec 31 |
| **Agency resellers**       | Salla designers and agencies get a 20% recurring revenue share and a co-branded demo.                                            | From launch      |
| **Proof content**          | 2 posts (AR/EN): "the store support we automated" and "why our agent says it found no answer".                                   | Launch week      |

The first post moves to the day the site is live (approved 2026-12-24); the calendar still shows the older dates. Post by post: [marketing/launch-calendar.md](./marketing/launch-calendar.md) (#507).

## 5. Launch runbook (2027-01-26)

- **T-7:** #142 go-live checklist green. Status page live. Help center (#353) live. KPI dashboard (#352) live.
- **T-3:** Salla listing approved, or the fallback (the website widget) is ready. Scoreboard page tested.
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
| Salla review delay                      | The website widget works without the app                             |
| Price below LLM cost                    | Margin check in #350; quota cap #106                                 |
| Legal not ready                         | Invite-only beta under a pilot agreement                             |
| Wrong answer goes viral                 | Strict refusal, Arabic eval gate, scoreboard shows refusals honestly |
| Launch slips                            | Next window 2027-03-22 (after Eid)                                   |
