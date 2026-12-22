# Competitor naming review (#124)

> Written before the rename: «واصل» here is the former name. Use «بَيْنُون» (Baynun) in any copy taken from this page.

Purpose: rules for naming competitors in public copy. Last reviewed: 2026-12-15.

**Status:** DRAFT for the owner and counsel. An agent made this first pass. It
is not legal advice. Every "counsel to confirm" item needs a written answer on
#124.

**Scope:** every public place where Baynun names a competitor or a third-party
trademark: the compare and alternatives pages, the blog, marketing
translations, metadata, JSON-LD, the sitemap and the legal pages. Integration
code that is never shown as marketing copy is out of scope.

## Summary

- **Chatbase is the only competitor named** in public copy: on `/compare/chatbase`,
  `/alternatives/chatbase` and the draft blog post `chatbase-vs-baynun`. No
  other competitor (Tidio, Intercom, respond.io, ManyChat, WATI, Freshchat,
  Zoho) is named. No competitor logo is used.
- 🚨 **The comparison pages are live without approval.** The blog post is
  `status: draft`, but `/compare/chatbase` and `/alternatives/chatbase` render
  and are in the sitemap (`apps/web/src/app/sitemap.ts`). Recommendation: add a
  `comparisonsApproved: false` flag to `apps/web/src/config/claims.ts`. It
  should return `notFound()` for both routes and keep them out of the sitemap
  until this review is signed.
- 🚨 **Two readings of Chatbase's prices conflict:**
  - `docs/archive/audit/04-competitors.md:18` (read 2026-11-29): Hobby US$22, Basic
    US$84, Business US$280 billed yearly.
  - The compare data (read 2026-12-05): US$40, US$150 and US$500 billed
    monthly.

  Re-read the page and archive it before launch.

- ⚠️ **No source is archived.** A `retrievedAt` date alone cannot prove what a
  page said. Recommendation: add `archiveUrl` (Wayback link or a screenshot in
  `docs/`) to `FactSource`.
- ⚠️ **No statement that Baynun is not affiliated with Chatbase.** The notice
  says only "trademark of its owner". See C15 and B6.
- ⚠️ **The Arabic blog title transliterates the mark.** «شات بيس بالعربي» can
  read as an Arabic edition of Chatbase. See B2.

## Names checked (#849)

The beta-gating tests read this list. With `NEXT_PUBLIC_FLAG_COMPETITOR_PAGES`
off (the default), no name below may appear on a rendered AR or EN marketing
page, and every blog post that names one must be gated. Add a name here when a
new competitor is considered. One name per line.

<!-- competitor-names:start -->

- Chatbase
- شات بيس
- Tidio
- Intercom
- respond.io
- ManyChat
- WATI
- Freshchat
- Zoho

<!-- competitor-names:end -->

## Mentions

Recommendations: **KEEP** as is · **SOFTEN** (replacement wording given) ·
**REMOVE** · **ADD** (a missing line).

Abbreviations:

- CI = `packages/cms/src/collections/compare/index.ts`
- MJ = `packages/i18n/src/translations/{en,ar}/marketing.json`
- CB = `packages/cms/src/collections/blog/content/chatbase-vs-baynun/{en,ar}.mdx`

### Compare and alternatives pages

| ID  | Where                                        | Wording                                                                                                          | Type                       | Source + read date              | Rec                       | Reason                                                                                          |
| --- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------- |
| C1  | CI:70-71, page metadata, breadcrumb JSON-LD  | "Baynun vs Chatbase: an Arabic-first Chatbase alternative" / «واصل مقابل Chatbase: بديل Chatbase عربي من الأساس» | Name in title and metadata | n/a                             | KEEP (counsel to confirm) | Name only, as plain text. "Arabic-first" describes Baynun, not Chatbase                         |
| C2  | CI:74-75                                     | "A sourced comparison of Baynun and Chatbase on pricing, languages…"                                             | Meta description           | n/a                             | KEEP                      | Neutral                                                                                         |
| C3  | CI:80-85                                     | "Looking for a Chatbase alternative? … move your agent to Baynun in a few steps."                                | Name in title, SEO         | n/a                             | SOFTEN                    | "A few steps" promises how little effort it takes                                               |
| C4  | `apps/web/src/config/paths.ts`, `sitemap.ts` | `/compare/chatbase`, `/alternatives/chatbase`                                                                    | Name in URL                | n/a                             | KEEP + GATE               | Names in URLs are common; counsel to confirm. Gate the pages until this review is signed        |
| C5  | CI:98-99                                     | "Hobby US$40/month, Basic US$150/month, Business US$500/month billed monthly (20% less billed yearly)…"          | Competitor price           | chatbase.co/pricing, 2026-12-05 | KEEP after re-check       | Conflicts with the 2026-11-29 reading. Re-read, archive, and re-check within 30 days of go-live |
| C6  | CI:113-114                                   | "95+ languages including Arabic, with automatic language detection."                                             | Factual row                | chatbase.co FAQ, 2026-12-05     | KEEP                      | Repeats their own claim fairly                                                                  |
| C7  | CI:128-129                                   | "WhatsApp integration listed as included on every plan…"                                                         | Factual row                | Pricing, 2026-12-05             | KEEP                      | Accurate, and in their favour                                                                   |
| C8  | CI:143-144                                   | "Shared inbox and ticketing (Chatbase Helpdesk) on the Basic plan and above."                                    | Factual row, product name  | Pricing, 2026-12-05             | KEEP                      | Uses the product name only                                                                      |
| C9  | CI:158-159 (and CB:43)                       | "…it doesn't name a hosting region."                                                                             | Says something is missing  | FAQ, 2026-12-05                 | SOFTEN                    | A claim that something is missing is hard to prove; say what we didn't find, and where          |
| C10 | CI:167-185, CB:52-57                         | Migration steps ("List the pages your Chatbase agent was trained on…")                                           | Steps                      | n/a                             | KEEP                      | Describes what the customer does; says nothing about Chatbase                                   |
| C11 | CI:191-196                                   | FAQ "Is Baynun a Chatbase alternative?"                                                                          | FAQ, FAQPage JSON-LD       | n/a                             | KEEP                      | Neutral, and admits WhatsApp isn't live                                                         |
| C12 | CI:202-207                                   | "From Chatbase's public pages. Each fact links to its source…"                                                   | Sourcing note              | n/a                             | KEEP                      | Good practice                                                                                   |
| C13 | CI:213-218 (and CB:69-71)                    | "Do I need to export anything from Chatbase?" → "No. …"                                                          | FAQ                        | n/a                             | SOFTEN                    | Make clear that conversation history doesn't move                                               |
| C14 | `comparison.tsx`, MJ `compare.*`             | Table header `{name}`, "Baynun and {{name}} side by side", "Move from {{name}} to Baynun"                        | Name in UI                 | n/a                             | KEEP                      | Plain-text name, no logo                                                                        |
| C15 | MJ:397 (en) / 417 (ar)                       | "{{name}} is a trademark of its owner. We read these facts…"                                                     | Trademark notice           | n/a                             | SOFTEN                    | Add that Baynun is not affiliated with or endorsed by the competitor                            |

### Blog (`chatbase-vs-baynun`, draft)

| ID  | Where     | Wording                                                                           | Type                                  | Source + read date | Rec                | Reason                                                            |
| --- | --------- | --------------------------------------------------------------------------------- | ------------------------------------- | ------------------ | ------------------ | ----------------------------------------------------------------- |
| B1  | CB en:2-4 | "Chatbase vs Baynun: choosing an AI agent for Arabic customer service"            | Name in title, keyword                | n/a                | KEEP               | Neutral                                                           |
| B2  | CB ar:2,4 | «بديل شات بيس بالعربي: مقارنة بين Chatbase وواصل», keyword «بديل شات بيس بالعربي» | Transliterated mark in title, keyword | n/a                | SOFTEN             | Reads as an Arabic edition of Chatbase, which implies affiliation |
| B3  | CB:13-43  | Per-fact links, "as we read them on December 5, 2026"                             | Sourced facts                         | 2026-12-05         | KEEP (re-check C5) | Matches the compare data                                          |
| B4  | CB:47-50  | "Chatbase may suit you if… Baynun may suit you if…"                               | Balanced comparison                   | n/a                | KEEP               | Fair to both; doesn't rank them                                   |
| B5  | CB:61-63  | "Is Baynun a Chatbase alternative? Yes, if…"                                      | FAQ                                   | n/a                | KEEP               | The answer is qualified                                           |
| B6  | CB, end   | (none)                                                                            | Missing notice                        | n/a                | ADD                | Add a line saying Baynun is not affiliated with Chatbase          |

### Other third-party marks

| ID  | Where                                                                      | Wording                                                                                       | Type                                 | Rec                                         | Reason                                                                                              |
| --- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| M1  | MJ `pricing` (shown only when `whatsappLive`)                              | "Meta's WhatsApp messaging fees are passed through at cost."                                  | Meta and WhatsApp names, price claim | KEEP (counsel to confirm)                   | The names only say whose fees they are. "At cost" must match billing (#121)                         |
| M2  | MJ `landing.faq.items.whatsapp`                                            | "There is no one-click connection to Meta… after Meta has verified your business."            | Meta and WhatsApp names              | KEEP                                        | Describes the setup; implies no partnership                                                         |
| M3  | Blog posts `whatsapp-business-api-saudi-arabia`, `whatsapp-24-hour-window` | "WhatsApp Business API in Saudi Arabia…", "templates that Meta has approved"                  | Marks in titles; platform rules      | SOFTEN                                      | Add a dated source line and a trademark notice. Never use the WhatsApp logo, or "official partner"  |
| S1  | MJ waitlist platform list                                                  | "Salla", "Zid"                                                                                | Platform names                       | KEEP                                        | Plain names. Don't add "official app" or "partner" until the Salla app is approved (#99)            |
| O1  | `legal/content/privacy-policy/{en,ar}.mdx:54`, `sub-processors`            | "our AI provider (OpenAI). Under our agreement, this data is not used to train their models." | Processor name, contract claim       | KEEP the name; counsel to confirm the claim | The name is a required disclosure. The training claim needs the provider terms on file (#121, #136) |

Out of scope, but worth checking: `docs/archive/audit/04-competitors.md:78` lists a Salla
app called "Wasl". That could clash with the Baynun name, so consider a trademark
clearance search.

## Replacement wording

| ID  | EN                                                                                                                                                                                    | AR                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| C3  | Looking for a Chatbase alternative? Compare the sourced facts, then see the steps to set up your agent in Baynun.                                                                     | تبحث عن بديل Chatbase؟ قارن الحقائق بمصادرها، ثم اطّلع على خطوات إعداد وكيلك في واصل.                                                       |
| C9  | Its FAQ says data is stored on AWS servers and encrypted in transit and at rest. We didn't find a hosting region on that page.                                                        | تذكر صفحة الأسئلة الشائعة لديه أن البيانات مخزّنة على خوادم AWS ومشفّرة أثناء النقل والتخزين، ولم نجد منطقة الاستضافة في تلك الصفحة.        |
| C13 | No export is needed to start. Baynun learns from your website link and PDF files. Your Chatbase conversation history and settings don't move over.                                    | لا يلزم تصدير شيء للبدء. يتعلّم واصل من رابط موقعك وملفات PDF، ولا تنتقل سجلات المحادثات والإعدادات من Chatbase.                            |
| C15 | {{name}} is a trademark of its owner. Baynun is not affiliated with or endorsed by {{name}}. We read these facts on its public pages on the dates shown; they may have changed since. | {{name}} علامة تجارية لمالكها، وواصل غير تابع له ولا معتمد منه. قرأنا هذه المعلومات في صفحاته العامة في التواريخ الموضّحة، وقد تكون تغيّرت. |
| B2  | (no change)                                                                                                                                                                           | Title: «مقارنة بين Chatbase وواصل لخدمة العملاء بالعربية»; keyword: «بديل Chatbase»                                                         |
| B6  | Chatbase is a trademark of its owner. Baynun is not affiliated with or endorsed by Chatbase.                                                                                          | Chatbase علامة تجارية لمالكها، وواصل غير تابع له ولا معتمد منه.                                                                             |
| M3  | Checked against Meta's WhatsApp Business Platform documentation on <date>. WhatsApp and Meta are trademarks of Meta Platforms, Inc.                                                   | راجعنا هذه المعلومات في وثائق منصة واتساب للأعمال لدى Meta بتاريخ <date>. واتساب وMeta علامتان تجاريتان لشركة Meta Platforms.               |

The C3 change also needs `apps/web/src/lib/compare.test.ts` updated, because
that test requires the titles to contain "Chatbase alternative" / «بديل Chatbase».

## Allowed phrases (proposed)

| EN                                                                                       | AR                                                            |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Baynun vs {Name}                                                                         | واصل مقابل {Name}                                             |
| Baynun and {Name} compared                                                               | مقارنة بين واصل و{Name}                                       |
| An alternative to {Name} / {Name} alternative                                            | بديل {Name}                                                   |
| Moving from {Name}? See the steps                                                        | تنتقل من {Name}؟ اطّلع على الخطوات                            |
| According to {Name}'s pricing page (read {date})…                                        | بحسب صفحة الأسعار لدى {Name} (قُرئت في {date})…               |
| {Name} may suit you if…; Baynun may suit you if…                                         | قد يناسبك {Name} إن…، وقد يناسبك واصل إن…                     |
| Prices and features change; check their site before you decide.                          | الأسعار والميزات تتغير، فراجع موقعهم قبل أن تقرر.             |
| {Name} is a trademark of its owner. Baynun is not affiliated with or endorsed by {Name}. | {Name} علامة تجارية لمالكها، وواصل غير تابع له ولا معتمد منه. |
| For Salla and Zid stores                                                                 | لمتاجر سلة وزد                                                |

## Not allowed (proposed)

- Ranking words about a competitor: better, worse, cheaper, best, #1, "beats",
  "unlike {Name}, we…" / أفضل، أسوأ، أرخص، أغلى، الأول، «على عكس {Name}».
- Any logo, icon, screenshot or brand colour of a competitor, Meta, WhatsApp,
  Salla, Zid or OpenAI.
- "Official", "partner", "certified", "approved by", "powered by Meta/OpenAI",
  «شريك رسمي», «معتمد من», unless there is a signed agreement.
- A competitor's mark that has been transliterated or changed, used as a
  keyword (for example «شات بيس بالعربي», "Arabic Chatbase").
- A competitor fact without a source link, a read date and an archived copy.
  No figures from third-party guides.
- Saying a competitor lacks something, beyond "we didn't find X on {page}".
- Disparaging claims or claims nobody can test ("unreliable", "confusing
  pricing", "hallucinates"). The audit wording in `docs/archive/audit/04-competitors.md`
  stays internal.
- Competitor data older than the re-check window. Proposal: 30 days for prices,
  90 days for features.

## Guard gaps (follow-up issues once approved)

Already in place:

- `apps/web/src/lib/compare.test.ts`: every competitor fact needs an https
  source on the competitor's own domain and a read date.
- `apps/web/src/config/blog-claims.test.ts`: a post that names a competitor
  links only to sourced pages and avoids ranking words.

Missing:

- The ranking-word check does not cover the compare data or `marketing.json`.
- Nothing checks how old a source is.
- No approval flag gates the comparison pages (see the summary).
- Nothing blocks "partner", "official" or "certified" wording next to Meta,
  WhatsApp, Salla or Zid.

## Sign-off

- [ ] Counsel: comparative wording and trademark use are approved (name, date)
- [ ] Owner: a decision on each SOFTEN, ADD and GATE item above
- [ ] Allowed and not-allowed phrase lists approved
- [ ] Chatbase prices re-read and archived within 30 days of go-live
