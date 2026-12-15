# Sales kit (#581)

**Status:** DRAFT for the owner. Everyone who sells uses this kit: the owner,
and Salla/Zid agencies once they sign up as resellers.

The kit uses only claims marked **PASS** in the #121 claims verification draft
(`docs/marketing/claims-verification.md`, PR #722). Lines that depend on an
open owner decision are marked ⏳ and stay out of conversations until it is
made.

| Piece                 | File                                                         | Use it for                                        |
| --------------------- | ------------------------------------------------------------ | ------------------------------------------------- |
| One-pager (AR/EN)     | [one-pager.md](./one-pager.md)                               | First message attachment, the follow-up, agencies |
| Demo call script      | [demo-call.md](./demo-call.md)                               | The 15-minute call and its objection answers      |
| Battlecard (Chatbase) | `docs/marketing/competitor-naming-review.md` (#124, PR #719) | What you may and may not say about competitors    |
| Outreach tracker      | [outreach-tracker.csv](./outreach-tracker.csv)               | One row per store; the rules are below            |
| Design-partner kit    | [design-partner-kit.md](./design-partner-kit.md) (#840)      | Recruiting 3-5 design partners for the beta       |

## Rules for everyone who sells

1. **Say only what the kit says.** Use no other numbers, customer names,
   "compliant", "certified" or "official partner" wording, and no claim about
   where data is hosted. If a prospect asks something the kit doesn't cover,
   say "I'll check and come back to you" and ask the owner.
2. **WhatsApp isn't live yet.** Say "today the agent runs on your website", and
   don't promise a WhatsApp date.
3. **Competitors:** use only the allowed phrases in the #124 review. Never say
   a competitor is worse, and never show their logo.
4. **Outreach rules:**
   - Contact only business contact details the store itself has published.
   - Touch each store at most **2 times**: the first message, and one
     follow-up 3 days later. Then stop.
   - When a store opts out, stop at once and mark the row `opted_out`.
5. **Personal data (PDPL):** the tracker holds business contact details only:
   the store name, the public business number or email, and the public page
   where you found it. Never record a person's private number, ID, address or
   notes about an individual. Delete a store's row when they ask, or 12 months
   after the last touch.

## Done when (#581)

- [x] One-pager AR/EN: problem, promise, proof, price, Founding-50 (price and
      Founding-50 lines are ⏳ until #121 C12/C13 are decided)
- [x] 15-minute demo call script and objection answers (extends GTM §1)
- [x] Battlecard from #124 linked (draft, PR #719)
- [x] Outreach tracker template: store, public contact, touches (max 2), demo
      link, status, opt-out; business contacts only
- [ ] Every claim is on the approved list (#121): every claim used is PASS in
      the draft; this needs the owner's sign-off on #121

## Tracker columns

| Column                                | Meaning                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `store_name`, `platform`, `store_url` | The store, `salla` or `zid`, and its public URL                                                        |
| `public_contact`                      | A business email or number the store published. Never a person's private contact                       |
| `channel`                             | Where you message the store: `whatsapp`, `email`, `instagram`, `x` or `other`                          |
| `contact_source_url`                  | The public page where you found it                                                                     |
| `touch_1_date`, `touch_2_date`        | The first message, and the one follow-up 3 days later. No third touch                                  |
| `demo_link`                           | The store's demo agent link (lasts 14 days)                                                            |
| `status`                              | `to_contact`, `contacted`, `follow_up_sent`, `call_booked`, `signed_up`, `not_interested`, `opted_out` |
| `opted_out`, `opt_out_date`           | `yes` stops all contact at once                                                                        |
| `owner`                               | Who sells to this store (owner or agency name)                                                         |
| `next_step`                           | The one next action and its date, such as "Onboarding call 2027-01-20"                                 |
| `notes`                               | Business facts only, such as the questions asked. Nothing about an individual                          |
