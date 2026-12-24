# Baynun — Brand guide

Purpose: name, voice, terms and copy rules. Last reviewed: 2026-12-15.

**Status:** v2 (replaces the provisional guide from the earlier working name)

Baynun (بَيْنُون) builds AI agents that answer customers on a business's website
and WhatsApp, Arabic first. This guide covers identity, voice, the visual
basics and social posts (§8). Exact tokens, contrast numbers and component
rules live in [DESIGN.md](./DESIGN.md).

## 1. Identity

- **Name:** Baynun. Arabic: بَيْنُون. Domain: baynun.com. In code, read
  `BRAND` from `@workspace/shared/constants`.
- **Mark:** "Rotational Relay" (owner-approved 2026-12-18, #874): two
  half-turn arms handing over to each other. Do not alter, recolour or
  mirror it. Rules in §1.1.
- **Category:** customer AI agents for websites and WhatsApp.
- **Audience:** businesses in Arabic-speaking markets, with English as the
  second language.

### 1.1 Logo system

**Originality.** Generated in Google Stitch and labelled there as inspired by an existing mark; no trademark search has been done. Owner must clear it before public launch.

**Construction.** One 100 x 100 grid, two arms, each a half-turn ring (radius 36) that ends in a square block, the second arm the first turned 180° about the centre. Arm 1 is the ink arm, arm 2 the primary arm.

- Arm 1: `M14.2 46A36 36 0 0 1 64 16.9V26h14v20H56V33a18 18 0 0 0-23.5 13Z`
- Arm 2: `M85.8 54A36 36 0 0 1 36 83.1V74H22V54h22v13a18 18 0 0 0 23.5-13Z`

**Files.**

| Asset                  | File                                                                            |
| ---------------------- | ------------------------------------------------------------------------------- |
| Mark (theme-aware)     | `packages/ui/shared/src/assets/svg/logo.svg` (`Icons.Logo`)                     |
| Wordmark and lockup    | `Wordmark` and `Logo` in `apps/web/src/modules/common/wordmark.tsx` (live text) |
| Favicon                | `apps/web/src/app/icon.svg` (paper tile)                                        |
| App icons, apple-touch | `apps/web/src/app/{favicon.ico,apple-icon.png}`, `public/images/icon-*.png`     |
| Email logos (PNG)      | `apps/web/public/images/logo{,-ar,-en}.png`                                     |
| Share card             | `src/lib/og-image.tsx` (English), `src/assets/og/og-ar.png` (Arabic)            |
| Widget "powered by"    | `MARK_PATHS` in `apps/web/widget/src/index.ts`                                  |

The app icons, apple-touch icon, favicon.ico and the email PNGs are rasters
that still show the old "Nun" mark until they are exported again from the SVG.

**Colour.** In the app the mark is theme-aware: arm 1 is `currentColor` (set
`text-foreground`), arm 2 is `var(--primary)`.

| Theme | Arm 1 (ink)     | Arm 2 (primary)  | Ground          |
| ----- | --------------- | ---------------- | --------------- |
| Light | `#141416`       | indigo `#2B2788` | paper `#F7F5F0` |
| Dark  | paper `#F7F5F0` | `#A3A2FF`        | page `#141416`  |

One-colour use (widget footer, print): both arms in the surrounding text colour.

**Wordmark.** The name is live text, never outlines, in the display face at
weight 600: Albert Sans, lowercase "baynun", for Latin; IBM Plex Sans Arabic,
"بينون" without harakat, for Arabic. Running copy keeps بَيْنُون. The mark
comes first, then the name (`translate="no"`). Static files (share cards,
email, favicon) use the mark alone, or the name set by that surface's own font
pipeline; a file never carries text in a font it cannot load.

**Clear space and minimum size.** Keep one arm width (about 14 % of the mark's
width) clear on every side. Minimum mark size 16 px. App and favicon tiles keep
a 12 % safe area; maskable icons 20 %.

**Don't:** recolour outside the table above; add gradients, outlines, shadows
or sparkles; stretch, rotate, mirror or split the arms; letter-space the
Arabic; set the name in another face; outline the name into paths.

**Which lockup where.** One horizontal lockup (mark + wordmark) wherever
someone meets the brand; the mark alone only where the brand is already
established.

| Surface                                    | Use                                                 | Size                                              |
| ------------------------------------------ | --------------------------------------------------- | ------------------------------------------------- |
| Landing header and footer                  | Horizontal lockup in the page's language            | Mark 28 px                                        |
| Auth pages                                 | Horizontal lockup                                   | Mark 32 px                                        |
| Dashboard sidebar, expanded                | Horizontal lockup                                   | Mark 28 px                                        |
| Sidebar collapsed, phone top bar           | Mark only                                           | 24 to 32 px                                       |
| Favicon                                    | Mark on a paper tile                                | SVG + 16, 32, 48 px ICO                           |
| App icon, PWA, apple-touch                 | Mark on a paper tile; full-bleed where the OS masks | 180, 192, 512 px; maskable art in the centre 60 % |
| Emails                                     | Logo PNG in the email's language                    | 28 px tall                                        |
| Hosted chat and widget "powered by"        | One-colour mark beside the text                     | 12 px                                             |
| Store listing, slides, print, social cover | Stacked bilingual lockup (mark, بينون, baynun)      | Mark 64 px or larger                              |

**Direction.** The lockup follows the reading direction: the mark leads on
the right in Arabic and on the left in English. The mark itself never mirrors.

**Clear space and minimum size.** Keep a quarter of the mark's height clear
on every side. Minimum: mark 16 px (use the favicon cut below 24 px),
wordmark 12 px cap height.

**Colour.** Mark: `primary` on paper (#2B2788, 11.02:1), dark `primary` on dark
(#A3A2FF, 7.42:1), glow on the night band (#7F8CFF, 6.55:1). Wordmark: ink, or
paper on dark. One-colour versions are all ink or all paper. Tiles: indigo
with a paper glyph, or glow with a night glyph.

**Don't:** add gradients, outlines, shadows or sparkles; stretch, rotate or
recolour outside these tokens; letter-space the Arabic; mirror the mark.

## 2. Principles

1. **Clarity:** plain language, visible sources, predictable controls.
2. **Control:** the business decides what the agent knows, how it acts and
   when a human takes over.
3. **Resolution:** every feature helps answer the customer correctly.
4. **Trust:** say "I could not verify that" before inventing an answer.
5. **Learning:** unanswered questions feed back into the knowledge.

## 3. Voice

- Direct, calm, reassuring. Quiet competence.
- Confident but never absolute.
- Clear over clever. Arabic copy is written in Arabic, not translated word by
  word from English.

| Say                                                   | Do not say                              |
| ----------------------------------------------------- | --------------------------------------- |
| "Connect a knowledge source"                          | "Magic auto-learning"                   |
| "Test your agent before you publish"                  | "Revolutionary autonomous intelligence" |
| "I could not verify that from the available sources." | "Guaranteed 100% accurate AI"           |
| "A team member will continue this conversation."      | "Seamless full autonomy"                |

## 4. Look and feel

Calm, precise, warm, and sure of itself. Ink, one indigo and an off-white
paper; on the night band the indigo brightens to the glow. Product evidence
over decoration. (Design system approved 2026-12-18, #271/#873; it replaced
brand B of 2026-12-01.)

| Role                            | Light                                    | Dark                                |
| ------------------------------- | ---------------------------------------- | ----------------------------------- |
| Paper (background)              | `#F7F5F0` `oklch(0.97 0.007 88.6)`       | `#141416` `oklch(0.192 0.004 286)`  |
| Ink (foreground)                | `#141416` `oklch(0.192 0.004 286)`       | `#F7F5F0` `oklch(0.97 0.007 88.6)`  |
| Indigo (primary)                | `#2B2788` `oklch(0.349 0.155 276.5)`     | `#A3A2FF` `oklch(0.75 0.133 283.2)` |
| Glow (night accent)             | `#A3A2FF` on the night band, both themes |                                     |
| Success / warning / destructive | `#2E6049` / `#8A5A19` / `#BA1A1A`        | `#86C9A8` / `#E2B56E` / `#FFB4AB`   |
| AI surface                      | `#ECEBF6` with indigo text               | `#222150` with `#CFCEFF` text       |

Every listed text pair meets WCAG AA (4.5:1). The indigo button is 11.02:1
in light and 7.48:1 in dark. DESIGN.md has the full table.

- **Type:** Albert Sans for display headings (Latin, weight 600), Commissioner
  (Latin text), IBM Plex Sans Arabic (Arabic text, and Arabic headings), Source
  Code Pro (IDs, code). Arabic line-height 1.75 for text, 1.3 for display.
  Never letter-space Arabic.
- **Headlines:** two-tone. The lead clause in ink, the continuation in the
  highlight colour. No eyebrow labels above headings.
- **Shape:** 6 px base radius. Pills only for chips and badges.
- **Elevation:** flat and border-led: a hairline under cards, a hairline ring
  (no drop) for popovers and the widget.
- **Colour stages (marketing):** saturated indigo or warning-tint panels with a
  fine eight-point lattice and grain, only behind product scenes. Page
  chrome stays neutral; the accent never leaks into body text.
- **Motion:** short (120 / 200 / 280 ms), one ease-out curve, one rise
  distance. Streaming chat text is the signature motion. Marketing scenes
  play once in view; no count-up numbers, nothing loops past 5 s.
- **Imagery:** real product UI with Arabic sample data, labelled as an
  example. No stock photos, 3D blobs or gradients as content. Small line
  glyphs in ink for empty states.
- **Icons:** lucide, 1.5 px stroke, 16 or 20 px. Directional icons mirror in
  RTL.
- **Mark:** "Rotational Relay" (#874, §1.1). Raster icons and email PNGs
  still show the old mark until re-exported.

## 5. States

Every interactive component and page handles: default, hover, focus (solid
2 px indigo outline, 2 px offset), active, disabled, loading or skeleton, empty
(with a next step), success, error, validation error (inline), permission
denied, session expired, offline, retry, partial failure.

## 6. Glossary

One canonical term per concept, in product, help, emails and marketing.
Merged from the old baynun `GLOSSARY.md` and the PRD terms (PRD §3). Source:
audit finding MKT-09 (`docs/archive/audit/05-copy-marketing.md` §3.4).

| EN                          | AR (canonical)       | Rule                                                                    |
| --------------------------- | -------------------- | ----------------------------------------------------------------------- |
| Baynun                      | بَيْنُون             | Brand name. Never write it another way.                                 |
| workspace                   | مساحة العمل          | The tenant (code: `organization`). Never منظمة or مؤسسة.                |
| agent                       | وكيل                 | Never بوت in product. SEO pages may use بوت / شات بوت in titles and H2. |
| AI employee (metaphor)      | موظف ذكي             | Marketing headline only, once. Every later noun is وكيل.                |
| knowledge                   | المعرفة              | The collection of a workspace's sources.                                |
| source                      | مصدر                 | A file, link, text or Q&A pair. Long form: مصدر معرفة.                  |
| Q&A pair                    | سؤال وجواب           |                                                                         |
| playground                  | ساحة التجربة         | Add "(Playground)" once in help articles.                               |
| release                     | إصدار                | A frozen version of the agent.                                          |
| publish                     | نشر                  | Button: انشر.                                                           |
| conversation                | محادثة               | Never دردشة.                                                            |
| visitor / customer          | زائر / عميل          | The person chatting. Use عميل in sentences.                             |
| contact                     | جهة اتصال            | The stored customer profile.                                            |
| inbox                       | صندوق الوارد         | The shared team inbox.                                                  |
| handoff / escalation        | تسليم لموظف          | User-facing word is تسليم for both. Pending state: بانتظار موظف.        |
| take over / give back       | تولّي / إعادة للوكيل |                                                                         |
| lead                        | عميل محتمل           | Plural: عملاء محتملون (عملاء محتملين as object or after a preposition). |
| lead capture                | جمع بيانات العملاء   |                                                                         |
| appointment                 | موعد                 | A request is طلب موعد.                                                  |
| channel                     | قناة                 | The website widget is ويدجت الموقع.                                     |
| widget                      | ويدجت                | Define once in onboarding as أيقونة المحادثة على موقعك.                 |
| action (tool)               | إجراء                | A controlled external operation.                                        |
| citation                    | المصدر               | Show as "المصدر". IDs in mono.                                          |
| unanswered question         | سؤال بلا إجابة       | The unresolved queue.                                                   |
| feedback                    | تقييم                | Thumbs up or down on a reply.                                           |
| insight                     | ملاحظة               | رؤى only in analytics headings.                                         |
| instructions                | التعليمات            | The agent's configured behaviour.                                       |
| automatic replies           | الرد الآلي           | Never "الذكاء متوقف". Paused state: الرد الآلي متوقف.                   |
| plan / quota                | الخطة / الحد         |                                                                         |
| member / teammate           | عضو / زميل           |                                                                         |
| template message (WhatsApp) | قالب رسالة           |                                                                         |
| business                    | النشاط التجاري       | Never شركة.                                                             |
| audit log                   | سجل التدقيق          |                                                                         |
| no code                     | بدون برمجة           | Everywhere. Never بدون كود.                                             |

## 7. Microcopy

### 7.1 Rules

1. Say what happened, then what to do. Never blame the user. No "عفوًا" or
   "Oops".
2. Buttons are verb + object, sentence case in English, at most 3 words in
   Arabic ("أضف مصدرًا", "Add a source"). One verb per action everywhere:
   أضف for sources, ارفع only for files.
3. Destructive actions name the thing and the consequence. The button
   repeats the verb ("احذف الوكيل"), never "نعم" or "OK".
4. Empty state: one sentence of value and one primary action.
5. Errors: cause, then fix, then a retry button, plus a short code in mono
   for support. Never show provider names or stack text.
6. Status words are fixed: مسودة / منشور / متوقف (draft / published /
   paused).
7. AI disclosure is mandatory: the widget shows a "وكيل ذكي" chip and a
   handoff says "المحادثة الآن مع [الاسم]".
8. No exclamation marks, except one success message per flow. At most one
   em dash per paragraph.
9. Every new English string ships with its Arabic string in the same PR.

### 7.2 Numerals

- Latin digits (0-9) in both languages. Format with the `nu-latn`
  extension (for example `ar-SA-u-nu-latn-ca-gregory`) and Gregorian dates.
- Ranges use an ASCII hyphen: "3-10".
- Arabic currency goes after the amount ("449 ر.س"); English goes before
  ("SAR 449").
- Wrap phone numbers, URLs, emails and IDs in `dir="ltr"`.
- No count-up animated numbers.

### 7.3 Plurals

- Never build a plural by joining strings. Use i18next plural keys.
- Arabic needs all six forms: `_zero`, `_one`, `_two`, `_few` (3-10),
  `_many` (11-99), `_other`. English needs `_one` and `_other`.

| Key      | AR                | EN                      |
| -------- | ----------------- | ----------------------- |
| `_zero`  | لا توجد محادثات   | (EN uses `_other`)      |
| `_one`   | محادثة واحدة      | 1 conversation          |
| `_two`   | محادثتان          | (EN uses `_other`)      |
| `_few`   | {{count}} محادثات | (EN uses `_other`)      |
| `_many`  | {{count}} محادثة  | (EN uses `_other`)      |
| `_other` | {{count}} محادثة  | {{count}} conversations |

### 7.4 Gender

- Prefer noun phrases, which carry no gender: "اكتمل الإعداد", "إضافة
  مصدر". Where a verb is needed, use the masculine imperative as the
  generic form ("أضف مصدرًا"), as Saudi B2B copy does.
- Never put a gendered verb next to a person's name. Write "المحادثة الآن
  مع [الاسم]", not "[الاسم] تولّى المحادثة".
- No gendered praise or greetings: not "أحسنت", not "أهلًا بك". Write
  "اكتمل الإعداد. وكيلك جاهز."
- The agent speaks in the first person without gendered adjectives: "لم
  أجد هذا في المعلومات المتاحة."

### 7.5 Banned buzzwords

Never in product, marketing, help or email copy, in either language. The
"Do not say" column in §3 still applies.

| EN                                  | AR                          |
| ----------------------------------- | --------------------------- |
| magic, magical, auto-learning magic | سحري                        |
| revolutionary                       | ثوري                        |
| 100% accurate, guaranteed accuracy  | دقة 100%، مضمون             |
| never invents, never wrong          | لا يخطئ أبدًا، لا يخترع     |
| seamless, full autonomy             | سلس تمامًا، استقلالية كاملة |
| full isolation (unless verified)    | عزل كامل                    |
| native Arabic AI                    | ذكاء عربي أصلي              |
| results (as an empty promise)       | نتائج                       |

### 7.6 Examples

| Type               | AR                                                                               | EN                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Empty: sources     | لا مصادر بعد. أضف رابط موقعك أو ملفًا ليبدأ الوكيل بالإجابة منه. [أضف مصدرًا]    | No sources yet. Add your website link or a file so the agent can answer from it. [Add a source]                       |
| Empty: inbox       | لا محادثات تنتظرك. ستظهر هنا عندما يطلب عميل التحدث لموظف.                       | Nothing waiting for you. Conversations appear here when a customer asks for a person.                                 |
| Error: generic     | تعذّر الحفظ. تحقق من اتصالك وحاول مجددًا. [إعادة المحاولة]                       | Couldn't save. Check your connection and try again. [Retry]                                                           |
| Error: quota       | وصلت إلى حد الرسائل لهذا الشهر. الرد الآلي متوقف؛ رقِّ خطتك لاستئنافه. [ترقية]   | You've reached this month's message limit. Automatic replies are paused; upgrade to resume. [Upgrade]                 |
| Validation         | أدخل بريدًا صحيحًا مثل name@company.com                                          | Enter a valid email, like name@company.com                                                                            |
| Agent can't answer | لم أجد هذا في المعلومات المتاحة. يمكنك طلب التحدث مع أحد الموظفين.               | I couldn't find that in the available information. You can ask to talk to a team member.                              |
| Handoff banner     | المحادثة الآن مع [الاسم]. الرد الآلي متوقف. [أعد التحكم للوكيل]                  | [Name] took over. Automatic replies are paused. [Give back to agent]                                                  |
| Destructive        | حذف الوكيل «متجر الريف»؟ ستُحذف محادثاته ومصادره ولا يمكن التراجع. [احذف الوكيل] | Delete the agent "Al Reef Store"? Its conversations and sources will be deleted. This can't be undone. [Delete agent] |
| Success            | تم النشر. وكيلك يرد الآن على موقعك.                                              | Published. Your agent is now live on your site.                                                                       |

## 8. Social

Rules for every post, caption, video, story and public reply on Baynun's
social accounts, including drafts written by AI tools. Sections 1-7 still
apply. AI tools draft; a person checks the draft against §8.8 and posts it.
Nothing is posted automatically.

### 8.1 Saudi dialect or MSA

- **Saudi dialect** on X, Instagram, TikTok and Snapchat: captions, hooks,
  voice-overs and replies. A light Saudi dialect that every region reads
  easily; no heavy regional slang, no Arabizi.
- **MSA** (plain, short sentences) on LinkedIn, and on every channel for
  prices, offers, terms and policy wording, where the exact words matter.
- **One Saudi dialect per post.** Use a plain "white" Saudi dialect that
  leans Najdi. Never mix Najdi and Hijazi forms in one post (for example وش
  with دحين), and skip local idioms such as يا طويل العمر.
- **One register per post.** Never mix dialect and MSA in one sentence.
  Dialect changes the verbs and the tone, not the product's names: the
  glossary terms (§6) stay the same, for example وكيل، محادثة، مصدر.
- **Arabic posts are all Arabic.** Write names in Arabic (بَيْنُون، واتساب، سلة،
  زد) and use Latin digits (§7.2). بوت and شات بوت appear only as a hashtag
  or search keyword, as on SEO pages (§6).
- **English** (LinkedIn and X only) is written fresh, not translated word by
  word (§3).
- **Public replies** use the register of the person being answered, except
  for the MSA cases above.

### 8.2 Voice per channel

**Channel priority** (#504): Instagram, X and TikTok are the main channels.
LinkedIn is for agencies and partners. YouTube holds evergreen product demos.
Snapchat is optional, posted only when there is time: its reach is mostly
shoppers, not store owners.

| Channel   | Who reads it                                      | Register                                     | Format                                                              |
| --------- | ------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| X         | Store owners, the Saudi e-commerce and tech crowd | Saudi dialect; plain English                 | One idea per post; threads for how-tos; short public replies        |
| Instagram | Store owners                                      | Saudi dialect                                | Carousels and Reels of the real product; the first line is the hook |
| TikTok    | Younger sellers and new store owners              | Saudi dialect, spoken                        | Short vertical screen recordings; the problem in the first 2 s      |
| Snapchat  | Saudi followers, day to day                       | Saudi dialect, the most casual, still polite | Stories: behind the scenes, quick tests of the agent                |
| LinkedIn  | Agencies, partners and business buyers            | MSA; plain English                           | Longer posts: what we built, why, and what we learned               |

| Channel   | Say                                                                                                                                                | Do not say                                                         | Why                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------- |
| X         | الوكيل يرد على عملائك من صفحات متجرك ويبيّن المصدر. وإذا ما لقى الجواب في صفحاتك، يقول إنه ما لقاه بدل ما يخمّن، والعميل يقدر يطلب موظف.           | ذكاء اصطناعي سحري يرد على كل شي بدقة 100%                          | Banned words (§7.5); an absolute promise                      |
| X         | وش أكثر سؤال يوصلك من عملائك بعد نص الليل؟                                                                                                         | أفضل بوت خدمة عملاء في السعودية                                    | A superlative we cannot prove; بوت for the product (§6)       |
| Instagram | 3 أسئلة توصلك من عملائك كل يوم، وكيف يرد عليها الوكيل من صفحات متجرك                                                                               | يثق بنا أكثر من 500 متجر                                           | A usage number without proof (`hasCustomerProof`)             |
| Instagram | جرّبناه على أسئلة الشحن والاسترجاع. هذي الردود مثل ما طلعت، ببيانات تجريبية.                                                                       | متوفر الحين على واتساب للأعمال                                     | Not live yet (`whatsappLive`)                                 |
| TikTok    | الساعة 2 الفجر وعميلك يسأل عن الاسترجاع. خلني أوريك وش يرد الوكيل.                                                                                 | يشتغل لحاله وما يحتاجك أبدًا                                       | "Full autonomy" (§7.5); the business stays in control (§2)    |
| TikTok    | عندك سؤال يتكرر كل يوم؟ أضفه مع جوابه مرة وحدة، والوكيل يرد فيه على عملائك.                                                                        | عملاؤنا يقولون: مبيعاتي تضاعفت                                     | An invented testimonial and result (`hasCustomerProof`, §7.5) |
| Snapchat  | اليوم نجرّب الوكيل على أسئلة متجر عطور. تابعونا.                                                                                                   | جديد: ادفع بمدى وأبل باي داخل بَيْنُون                             | Not live yet (`paymentsLive`)                                 |
| Snapchat  | سألناه سؤال ما له جواب في صفحات المتجر. شوفوا وش قال.                                                                                              | ما يغلط أبدًا                                                      | Banned words (§7.5)                                           |
| LinkedIn  | لماذا يقول وكيل بَيْنُون «لم أجد هذا في المعلومات المتاحة»؟ لأن إجابة خاطئة واحدة قد تكلّف المتجر عميلًا.                                          | منصة متوافقة مع نظام حماية البيانات الشخصية                        | Compliance wording without a legal review (`pdplReviewed`)    |
| LinkedIn  | We built Baynun for Saudi stores whose customers ask the same questions late at night. Here is what we learned testing it on shipping and returns. | Revolutionary native Arabic AI, trusted by hundreds of businesses. | Banned words (§7.5); customer proof (`hasCustomerProof`)      |

### 8.3 Claims

A post states only what Baynun does today. Claims that could be wrong live
in the claims registry, `apps/web/src/config/claims.ts`, the source of
truth; its evidence rules are in
[MARKETING_HONESTY.md](./MARKETING_HONESTY.md), and the owner signs off each
claim in #121. While a flag is `false`, no post, caption, voice-over,
on-image text, hashtag or reply states it, in either language. Check the
flag in `claims.ts` before posting; it wins over this table.

| Flag               | Not while the flag is off                          | AR example                            | EN example                     |
| ------------------ | -------------------------------------------------- | ------------------------------------- | ------------------------------ |
| `whatsappLive`     | WhatsApp is live or available                      | متوفر على واتساب للأعمال              | Now on WhatsApp                |
| `pricesPublished`  | (on) Prices before VAT; never without the VAT note | 149 ر.س شهريًا قبل الضريبة            | SAR 149 a month + VAT          |
| `paymentsLive`     | Customers can pay online; payment methods          | ادفع إلكترونيًا                       | Pay by card, Apple Pay or mada |
| `zatcaLive`        | ZATCA or e-invoicing                               | الفوترة الإلكترونية                   | ZATCA-ready                    |
| `pdplReviewed`     | Compliance, certification or a legal review        | متوافق مع نظام حماية البيانات الشخصية | PDPL compliant, certified      |
| `hasCustomerProof` | Customer logos, quotes, ratings or usage numbers   | يثق بنا أكثر من 100 متجر              | Trusted by 100+ stores         |
| `dataResidency`    | Where data is hosted (country or region)           | تُستضاف البيانات داخل المملكة         | Hosted in Saudi Arabia         |
| `orderStatusLive`  | The agent answers order status from Salla          | يعرف حالة الطلب من سلة                | Order status from Salla        |

Not in the registry, and not stated until #121 approves them: where data is
stored, how model providers use data, Saudi-dialect support, uptime or
reply-speed promises, and every "Do not use" row in
[MARKETING_HONESTY.md](./MARKETING_HONESTY.md#do-not-use).

Words: the "Do not say" column in §3 and the banned buzzwords in §7.5 apply
to every post, caption, hashtag and voice-over. No superlatives we cannot
prove: الأفضل، الأول، الوحيد; best, first, only.

### 8.4 Product visuals

- Screenshots and screen recordings come from the real product: a real
  workspace with sample data, labelled بيانات تجريبية or "Sample data"
  (§4, Imagery).
- Never post an AI-generated or edited chat screenshot. Edited means any
  change to what the product showed: text, replies, sources, names, times
  or numbers. Cropping, a device frame and the sample-data label are the
  only changes allowed.
- No AI-made or hand-built mock-ups of the dashboard, the widget or a
  conversation.
- Never show a real customer's conversation, name or details without the
  approval in §8.6.

### 8.5 AI labels

- Label anything AI made or changed that looks or sounds real: a person, a
  face, a voice, a place or an event. TikTok and Meta (Instagram) require
  it.
- Use the platform's own label where it has one: TikTok's AI-generated
  content setting, Meta's AI label on Instagram. Elsewhere, add مُولَّد
  بالذكاء الاصطناعي or "Made with AI" to the caption.
- Never make an AI version of a real person (the team, a customer, a public
  figure) or of their voice. Never present an AI person as a customer,
  employee or reviewer.
- Clearly illustrated graphics need no label. If in doubt, label it.
- This also follows SDAIA's guidance on disclosing synthetic content in
  Saudi Arabia (guidance, not law).

### 8.6 Approvals

The owner approves these in writing on the draft before it is posted. An
approval covers that post only.

| Item                  | Includes                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Claims                | Any claim in §8.3, and any statement about what Baynun does that the live site does not already make                           |
| Numbers               | Any figure: customers, conversations, accuracy, speed, time or money saved                                                     |
| Pricing               | Prices, plans, discounts and offers                                                                                            |
| Partners              | Naming, tagging or showing a partner, agency or platform (Salla, Zid, Meta)                                                    |
| Customer names        | Any store's or person's name, logo, handle, quote or conversation, with their written consent on file                          |
| Replies to complaints | Any public reply to a complaint, bug report or criticism. Draft it: acknowledge, no blame, no promise, offer a private channel |
| Competitors           | Naming or comparing Baynun with a competitor                                                                                   |

### 8.7 Arabic text in visuals

Set Arabic text in Canva, never inside an image or video model: models break
letter joins, dots and right-to-left order. Generate the image without
text, then add the words in Canva with the brand fonts (§4: Albert Sans for Latin
headlines, IBM Plex Sans Arabic for all Arabic text). Add them to the Canva brand
kit if they are missing.

### 8.8 Quality check

Every draft answers yes to all three before it is posted. One "no" means
rewrite it or drop it.

1. **True?** Every fact is true today and approved (§8.3, §8.6). Product
   visuals are the real product (§8.4); realistic AI content carries its
   label (§8.5).
2. **Sounds like us?** The voice (§3) and the channel's register (§8.1,
   §8.2), glossary terms (§6), no banned words (§7.5), no exclamation marks
   (§7.1).
3. **Useful to a store owner?** It helps a store owner learn, decide or do
   something, not only hear about Baynun.

### 8.9 Timing

- **Ramadan (from about 2027-02-08):** post after taraweeh and before sahoor,
  when people are online. Avoid the hours before iftar. Casual, simple
  recordings work better than polished campaigns; keep the tone calm, never
  hard-sell. No religious content in the brand's voice.
- **Outside Ramadan:** the times in the launch calendar §1.

### 8.10 Creators, reviews and Saudi rules

- **Creators:** pay or gift only creators who hold a valid Mawthooq licence
  (GCAM, now GAMR). Check the certificate, handle and expiry first.
- **Our own accounts:** a 2022 GCAM statement says companies posting on their
  own accounts need no licence. This is not confirmed for 2026; counsel
  confirms it in #118 before any paid or gifted creator post.
- **App store reviews:** ask happy stores for an honest review. Never offer a
  discount, gift or anything else for a review or a rating.
