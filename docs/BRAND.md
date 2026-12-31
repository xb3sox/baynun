# Baynun: brand guide

Purpose: the one page for writing or drawing anything for Baynun. Last reviewed: 2026-12-31.

**Status:** the look ([4](#4-look)) was approved by the owner on 2026-12-30 and the home page with its words on 2026-12-31. Both replace direction A, "Evidence", of 2026-12-24 (#1055).
The app, the website, the hosted chat, the widget and the emails follow it.
[DESIGN.md](./DESIGN.md) covers how the system is built in code. If anything disagrees with this page, this page wins.

| Looking for                                     | Section                      |
| ----------------------------------------------- | ---------------------------- |
| Name, logo, message, headlines                  | [1](#1-identity-and-message) |
| What we never say                               | [2](#2-never-say)            |
| Voice, formal Arabic and dialect                | [3](#3-voice)                |
| Colour, type, spacing, the evidence line, parts | [4](#4-look)                 |
| Fonts, icons, images: files and licences        | [5](#5-assets)               |
| One word per feature                            | [6](#6-glossary)             |
| Buttons, errors, numbers, plurals               | [7](#7-microcopy)            |
| Social posts                                    | [8](#8-social)               |

## 1. Identity and message

- **Name:** Baynun, in Arabic بَيْنُون. Domain: baynun.com. In code, read `BRAND` from `@workspace/shared/constants`.
- **Trademark:** the check of the name and mark is open (#947). Do not add ® or ™.

### 1.1 Logo

**The rule:** mark first, then the name, on a plain surface, in the colours below. Change nothing else.

- **Mark:** "Rotational Relay", two half-turn arms. It never mirrors, in either language.
- **Name:** outlines in the page's language, drawn from weight 600: `بينون` without vowel marks in IBM Plex Sans Arabic, or lowercase `baynun` in Albert Sans. Outlines never wait for a font. Screen readers get the name as text. Running text keeps بَيْنُون and Baynun.
- **Order:** the mark is on the right in Arabic and on the left in English.
- **Clear space:** one arm width, 14% of the mark's width, on every side.
- **Smallest mark:** 16 px. The "powered by" line is the one exception, at 12 px.
- **Files:** a file carries the name only in a font it can load. Otherwise use the mark alone.
- **Never:** gradient, outline, shadow, stretch, rotation, another typeface or letter-spaced Arabic.

| Surface                   | First arm           | Second arm          |
| ------------------------- | ------------------- | ------------------- |
| Light                     | ink `#141416`       | indigo `#2B2788`    |
| Dark                      | paper `#F7F5F0`     | `#A3A2FF`           |
| Indigo band, print, small | surface text colour | surface text colour |

| Where                                    | Use                                 | Mark size                                     |
| ---------------------------------------- | ----------------------------------- | --------------------------------------------- |
| Site header and footer, open sidebar     | Mark and name                       | 28 px                                         |
| Sign-in pages                            | Mark and name                       | 32 px                                         |
| Collapsed sidebar, phone top bar         | Mark only                           | 24 to 32 px                                   |
| Favicon and app icons                    | Mark on a paper tile                | 12% safe area; maskable art in the centre 60% |
| Emails                                   | PNG in the email's language         | 28 px tall                                    |
| Hosted chat and widget "powered by" line | One-colour mark beside the text     | 12 px                                         |
| Store listing, slides, print, covers     | Mark with بينون and baynun, stacked | 64 px or larger                               |

### 1.2 Message

|                   | Arabic                                  | English                                                  |
| ----------------- | --------------------------------------- | -------------------------------------------------------- |
| **What we are**   | وكيل ذكي لخدمة العملاء                  | AI customer agent for your website                       |
| **Headline**      | عميلك يسأل، وكيلك يرد                   | Customers ask. Your agent answers.                       |
| **Main button**   | جربه على متجرك                          | Try it on your shop                                      |
| **Second button** | اطلب دعوة                               | Request an invite                                        |
| **Footer line**   | وكيل ذكي يخدم عملاءك، وفريقك يكمل معهم. | An AI agent for your customers. Your team can take over. |

The owner approved these words with the new home page on 31 December 2026. The website speaks simple Saudi Arabic.

- **Who it is for:** owners of Saudi businesses with 1 to 20 people whose customers use their website. Online stores first, then salons and other service businesses. Clinics wait for legal advice. Stores that depend on Salla or WhatsApp join when those work.
- **Position:** the agent takes a customer's question to the next step on the business's own website. The team sees what needs a person.
- **Promise:** it replies from what you add, and it puts what needs you in front of you.
- **One name:** use "What we are" everywhere. No second category name, and no "AI employee" or موظف ذكي.

**Under the headline**

> وكيلك الذكي يرد على أسئلة عملائك في موقعك، ويحولهم لك إذا احتاجوك.
>
> Your AI agent answers customers on your website, from your shop’s own information, and hands over to you when they need a person.

**Other approved lines**

| Where                         | Arabic                                                                                              | English                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| One-liner; search description | وكيل ذكي على موقعك، يرد على عملائك من صفحات متجرك وياخذ طلبات المواعيد. جرّبه على متجرك بدون تسجيل. | An AI agent on your website that answers customers from your shop’s pages and takes appointment requests. Try it on your shop, no sign-up. |
| Page title                    | بينون: وكيلك الذكي لخدمة عملائك                                                                     | Baynun: your AI agent for customer service                                                                                                 |
| Share image                   | وكيل ذكي على موقعك: يجيب، ويمكنه حفظ رقم الجوال وتسجيل طلب الموعد                                   | An AI agent for your website: it answers, and it can save a mobile number and take an appointment request                                  |

**Proof:** the home panel «بانتظار متابعتك» / "Needs your attention" shows four groups:

1. customers waiting for a person
2. questions the agent could not answer
3. new appointment requests, and today's confirmed appointments
4. new leads to contact

**Section headlines**

| Arabic                          | English                              |
| ------------------------------- | ------------------------------------ |
| جربه على متجرك                  | Try it on your shop                  |
| يرد من معلوماتك أنت             | It answers from what you give it     |
| اللي ما يعرفه، علمه مرة وحدة    | If it doesn’t know, teach it once    |
| ياخذ طلبات المواعيد             | It takes appointment requests        |
| وإذا طلب يكلم أحد، تكمل أنت معه | If they want a person, you take over |
| أسعار واضحة بالريال             | Simple pricing in riyals             |
| قبل ما تبدأ                     | Before you start                     |
| مشغول؟ موقعك يرد عنك            | Too busy to reply? Your website can. |

**Before publishing this message:** the live AI model (#136), the worker (#1037), appointment requests on every plan (#1032) and the owner's written claims approval (#121) must be in place.

## 2. Never say

Claims need proof first: [MARKETING_HONESTY.md](./MARKETING_HONESTY.md) and `apps/web/src/config/claims.ts`.

| Never                                                                   | Say                                                                                                                                             |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Books appointments · يحجز المواعيد                                      | Takes the appointment request; your team confirms · يسجّل طلب الموعد، وفريقك يؤكده                                                              |
| Processes returns · ينفّذ الإرجاع                                       | Follows the steps you wrote; your team decides · يتبع الخطوات التي كتبتها                                                                       |
| That the agent moves the chat to a person by itself, or alerts the team | The customer can ask for a person, and your team continues with the whole conversation · يمكن للعميل طلب موظف، ويتابع فريقك ومعه المحادثة كاملة |
| WhatsApp, Salla, Zid or order status as working today                   | On your website, and through a chat link · على موقعك، وعبر رابط محادثة                                                                          |
| 24/7, instant, or "now" about a person's reply                          | Nothing. We do not promise a time                                                                                                               |
| Best, first, only · الأفضل، الأول، الوحيد                               | Show the product doing it                                                                                                                       |
| "Does more than answer"                                                 | Name the number, the appointment and the steps                                                                                                  |
| Never wrong, 100%                                                       | It can get something wrong; test it first · قد يخطئ، اختبره أولًا                                                                               |
| "One list" · قائمة واحدة                                                | What needs you · ما ينتظر متابعتك                                                                                                               |
| ما يحتاجك · ما يحتاج متابعتك                                            | ما ينتظر متابعتك. The others can read as "no need" in Saudi speech                                                                              |
| A bare وكيل the first time                                              | وكيل ذكي first, then الوكيل                                                                                                                     |
| طلب or طلب جديد for an appointment                                      | طلب موعد. The bare word reads as a purchase                                                                                                     |
| صفحتك الرئيسية for the dashboard                                        | لوحة التحكم                                                                                                                                     |

Also never:

- «والقرار لك» as a headline, or «اتباع خطواتك»
- «قريبًا» or «الآن» about when a person will reply
- that similar questions are grouped
- that an answer is matched to a phrase in its source

More banned words: [7.5](#75-banned-buzzwords).

## 3. Voice

Calm, direct and exact. Say what happens, and say who decides.

- **Clear over clever.** Short sentences and everyday words. Arabic is written in Arabic, not translated.
- **Show control.** The business writes the steps and confirms. The agent follows and records.
- **Admit limits.** "It can save a mobile number", not "it captures every lead".
- **Formal Arabic in the product:** screens, emails, help, prices, legal and consent text, and the agent's fixed replies.
- **Simple Saudi Arabic in three places only:** the website's pages, a customer's words in a sample chat, and [social posts](#81-saudi-dialect-or-msa).
- **No emoji** in the product or on the site.

| Say                                                   | Do not say                              |
| ----------------------------------------------------- | --------------------------------------- |
| "Add a source"                                        | "Magic auto-learning"                   |
| "Test your agent before you publish"                  | "Revolutionary autonomous intelligence" |
| "I could not verify that from the available sources." | "Guaranteed 100% accurate AI"           |
| "Your team confirms the time."                        | "Seamless full autonomy"                |

## 4. Look

The owner approved this look on 2026-12-30 for the whole product. It replaces direction A, "Evidence", of 2026-12-24 ([ADR-024](./decisions/ADR-024-design-system-2026-12-30.md)). In one line: a white work area on a soft grey frame, near-black text, and one indigo that always means "act here" or "this one is selected".

### 4.1 Colour

Ratios are WCAG contrast, light / dark, computed from the tokens in `colors/baynun.ts`.

| Role and token                      | Light     | Dark      | Use                                                 | Contrast                                                |
| ----------------------------------- | --------- | --------- | --------------------------------------------------- | ------------------------------------------------------- |
| Page `background`                   | `#FCFCFD` | `#111114` | The work area                                       | with ink 17.42 / 16.87                                  |
| Card `card`                         | `#FFFFFF` | `#19191E` | Cards, fields, second buttons                       | with ink 17.86 / 15.67                                  |
| Floating `popover`                  | `#FFFFFF` | `#202026` | Menus, popovers, dialogs                            | with ink 17.86 / 14.5                                   |
| Frame `sidebar`                     | `#F3F3F6` | `#0B0B0D` | Side menu and the area around the page              | with its text 7.68 / 9.56                               |
| Ink `foreground`                    | `#17171C` | `#F2F2F5` | Text                                                | on hover grey 15.84 / 13.45                             |
| Soft ink `muted-foreground`         | `#5F606C` | `#A4A5B1` | Labels, times, captions                             | on page 6.07 / 7.72; on hover grey 5.52 / 6.15          |
| Quiet `muted`                       | `#F4F4F7` | `#1D1D23` | Tiles inside a card, table headers, skeletons       | with soft ink 5.67 / 6.86                               |
| Hover `secondary`                   | `#F1F1F4` | `#26262D` | Hover, the customer's messages                      | with ink 15.84 / 13.45                                  |
| Indigo `primary`                    | `#3A34C0` | `#9A97FF` | Main button, links, focus, the selected thing       | on page 8.42 / 7.4; on card 8.63 / 6.88                 |
| Text on indigo `primary-foreground` | `#FFFFFF` | `#100C40` | Main button label                                   | on indigo 8.63 / 7.18                                   |
| Indigo tint `accent`                | `#EEEEFD` | `#25244A` | Selected row or chip, the agent's messages (`ai`)   | with indigo text 9.02 / 9.67                            |
| Amber `warning`                     | `#97540A` | `#F0B765` | A customer is waiting; internal notes               | on page 5.71 / 10.47                                    |
| Green `success`                     | `#17734A` | `#6FD3A2` | Done, connected                                     | on page 5.71 / 10.34                                    |
| Red `destructive`                   | `#C0232C` | `#FF9D97` | Errors, delete                                      | on page 5.82 / 9.44                                     |
| Field edge `input`                  | `#80818E` | `#777885` | The only edge of a field, checkbox or switch        | on page 3.76 / 4.32; on the greyest surface 3.13 / 3.75 |
| Hairline `border`                   | `#E6E6EB` | `#2A2A32` | Dividers and card edges; decorative                 | on page 1.21 / 1.32                                     |
| Amber tint `warning-tint`           | `#FBF2E3` | `#2C2316` | Waiting row, internal note                          | with amber 5.27 / 8.58; with ink 16.08 / 13.83          |
| Panel edge `panel-edge`             | `#D7D7DC` | `#303036` | Edge of a button, tag or chip that also has a label | decorative                                              |
| Logo indigo `--brand`               | `#2B2788` | `#A3A2FF` | The logo only                                       |                                                         |
| Indigo band `--stage-indigo`        | `#26217F` | `#1D1A5A` | The bar shown while an admin acts as a user         | with white 13.07 / 15.58                                |

- **One indigo, two jobs:** the main action, and what is selected. Never decoration.
- **Fields keep a clear edge.** `input` meets 3:1 on every surface in both themes. A button or tag may use the lighter panel edge because its label already shows where it is.
- **One meaning each:** amber means waiting, or a note only the team sees. Colour never carries a status without a word.
- **Dark mode** is a full second theme, not an inversion. Nothing light sits inside a dark page: pictures of the product come in both themes.

### 4.2 Type

| Script or use                         | Typeface             | Weights                        |
| ------------------------------------- | -------------------- | ------------------------------ |
| Arabic                                | IBM Plex Sans Arabic | 400, 500, 600, 700             |
| Latin text, headings, and all numbers | Geist                | 400, 500, 600, tabular numbers |
| Headlines on the home page            | Alan Sans            | 500, both scripts              |
| Codes and IDs for support             | Source Code Pro      | 500                            |

| Text                                    | Latin                                                           | Arabic                                                          | Weight                          |
| --------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------- |
| App: page title                         | 1.5rem                                                          | 1.5rem                                                          | 600                             |
| App: card or section title              | 1rem                                                            | 1.0625rem                                                       | 600                             |
| App: text, controls, tables             | 0.875rem                                                        | 0.9375rem                                                       | 400, 500 for controls and names |
| App: labels, times, tags, table headers | 0.8125rem                                                       | 0.8125rem                                                       | 400 or 500                      |
| App: message                            | 0.9375rem, 1rem on a phone                                      | 1.0625rem                                                       | 400                             |
| Home page: headline (h1)                | up to 60 px (66 px on very wide screens), from 36 px on a phone | up to 68 px (76 px on very wide screens), from 36 px on a phone | 500                             |
| Home page: section heading (h2)         | 44 px                                                           | 46 px                                                           | 500                             |
| Home page: text                         | 16 px                                                           | 17 px                                                           | 400                             |

- **Nothing smaller than 0.8125rem** (13 px). A field on a phone is at least 16 px, so the screen does not zoom.
- **Line height:** 1.5 in the app, 1.65 in Arabic, 1.7 on the site. Arabic headlines 1.22 to 1.42, Latin 1.1.
- **Never letter-space Arabic.** No small label above a heading.

### 4.3 Spacing, corners and depth

- **Spacing:** steps of 4 px. 8 inside a group, 16 inside a section, 24 between blocks. Page padding 32 px, 16 px on a phone.
- **Corners grow with the surface:** 4 px menu items, 8 px buttons and fields, 10 px tiles and menus, 14 px cards and dialogs, 18 px large pictures. Tags, chips, counts and avatars are round. Chat bubbles are 16 px with a 4 px corner at the top on the speaker's side.
- **Depth:** a hairline and a barely visible shadow on cards and buttons. A real shadow only on what floats: menus, popovers, dialogs, the website widget.
- **Never** a card inside a card, a gradient, a glow or a pattern.

### 4.4 The evidence line

It joins the customer's own words to the same words in what the team receives. No screen draws it today: the home page approved on 2026-12-31 shows whole chats instead. The rules below apply if it is used again.

**Parts**

1. **Kept words:** a thick underline under only the words that were saved.
2. **Join:** a thin line from the last kept word to the record.
3. **Landing:** the same words in the record, with the same thick underline. If the row shows a result the customer did not type, such as a name on a waiting row, the underline is thin.

Everything is `primary`. The thin line is always 2 px.

| Place                           | Thick underline | Gap under the text | Join                                                                                                      |
| ------------------------------- | --------------- | ------------------ | --------------------------------------------------------------------------------------------------------- |
| Landing, desktop                | 4 px            | 5 px               | Straight across an 88 px gutter, then 32 px into the panel to its first word (56 and 24 px below 1280 px) |
| Landing, phone: opening picture | 3 px            | 3 px               | Still side by side: 10 px gutter, panel 54% wide, 10 px inside it                                         |
| Landing, phone: other sections  | 3 px            | 3 px               | Stacked: a 24 px rail on the start side; the line runs down it and turns into the record                  |
| Inbox, 1440 px and wider        | 3 px            | 4 px               | Straight into the record column: 316 px wide, 24 px inside it                                             |
| Inbox, below 1440 px            | 3 px            | 4 px               | The record sits 8 px under the message, 24 px in; an elbow 12 px in from the start side joins them        |

**Rules**

- Both ends use line height 1.5 and share one baseline. Draw the underline on the text itself, so it follows wrapping and zoom.
- **More words after the last kept one:** in the inbox, drop 22 px from the start of each kept word, then run the thin line under the bubble. Never rule words that were not kept.
- **Several fields from one message:** on wide screens each kept phrase drops straight down into the field it fills. Below 680 px the records stack on the rail and share one line.
- **The whole conversation:** an elbow leaves the side of the customer's first message, passes the replies and ends under «المحادثة كاملة». Underline only that landing text, not the message.
- **Wrapped message in the opening picture on a phone:** only the last line carries the underline and the join. Kept words on the line above are weight 700.
- **Direction:** customer on the start side, record on the end side. Right to left in Arabic, left to right in English.
- **Waiting state, inbox:** «أكلم موظف» joins to «بانتظار أحد من الفريق» in amber. Below 1440 px, drop this line and underline; the header and the notice in the chat already say it.
- **Motion:** it draws once from the customer's words ([4.6](#46-icons-images-and-motion)).
- **Access:** the line is decoration. The record is real text with a label. In forced-colours mode, kept words get a normal underline.

**When there is no source**

- The agent's reply says it found no answer. It has **no source pill and no line**.
- The customer's whole question is underlined. The line passes the reply and lands on the same question under «أسئلة بلا إجابة».
- The record then shows how often it was asked, a field for your answer and the button «إضافة إلى المعرفة».
- On a phone the order is question, reply, record. The line runs down the 24 px rail past the reply.

**When there is a source:** show a pill under the reply with a page icon and the source's name only. No «مصدر الإجابة:» label.

**When nothing was saved:** no underline, no line, no empty record.

**Never use it**

- from the agent's reply to a source: we do not know which phrase came from where
- under words the product did not save
- as a divider, a link style, a heading ornament or a loading bar
- in the logo, or where no team record sits beside the chat, such as the widget
- across another line

One exception: on the closing band, the last phrase of the closing line runs into the button, in paper on indigo.

### 4.5 Components

| Part                  | Rule                                                                                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Buttons**           | 36 px in the app, 32 px in toolbars and rows, 48 px on the site, at least 44 px on phones. Weight 500. One filled button per view.                  |
| Main                  | Indigo fill, white text. Hover mixes in 10% white: label contrast 6.85 light, 7.94 dark.                                                            |
| Second                | White card fill, panel edge. Hover is grey.                                                                                                         |
| Quiet                 | No edge, no fill until hover. For everything else, and for icon buttons.                                                                            |
| Delete                | Red text on a quiet or second button; filled red only inside the confirm dialog.                                                                    |
| **Fields**            | 36 px, 44 px on phones, card fill, `input` edge. A visible label above; help or an error below.                                                     |
| **Focus**             | 2 px solid indigo outline, 2 px away.                                                                                                               |
| **Tags**              | 22 px, round, 0.8125rem at 500. Tinted for a status, panel edge for a plain label.                                                                  |
| **Status**            | A tag, or a small dot and a word. The word is always there.                                                                                         |
| **Chips**             | 32 px, 44 px on phones, round. Suggested questions and active filters. Selected: indigo tint.                                                       |
| **Source pill**       | Round, panel edge, page icon and the source's name.                                                                                                 |
| **Counts**            | 22 px round. Amber for waiting, indigo for unread, grey for other totals.                                                                           |
| **Tables**            | Header 0.8125rem in soft ink. Rows 44 to 48 px, hairlines between, hover grey, the whole row opens the record. On a phone the table becomes a list. |
| **Rows in the inbox** | Avatar, name, time, one-line preview. A waiting customer has an amber dot and the word. The open row has the indigo tint.                           |
| **Messages**          | Customer: grey, start side. Agent: indigo tint, end side. Teammate: card fill with a panel edge, end side.                                          |
| **Internal note**     | Amber tint and the label «ملاحظة داخلية» / "Internal note".                                                                                         |
| **Avatars**           | A photo, or the first letter on one of six soft colours, picked from the name so it never changes.                                                  |
| **Empty states**      | One icon, one sentence that says what will appear here, one button when there is something to do.                                                   |

### 4.6 Icons, images and motion

- **Icons:** lucide only, except company logos such as Google on sign-in (§5). Size: 16 px beside text and in buttons, 20 px alone. Arrows and send mirror in Arabic; checks, clocks and logos do not. Every icon-only button has a name.
- **Images:** the product, with Arabic sample data. The site may redraw a product screen in HTML if it matches the product; label it مثال توضيحي / "Example". Social posts use real captures only ([8.4](#84-product-visuals)).
- **Never:** stock photos, 3D shapes, sparkles, robots, invented logos, or gradients and patterns as decoration.
- **Sample people:** made-up names, and phone numbers with hidden digits: `05• ••• 1234`.
- **The line:** 550 ms on the site, 500 ms in the inbox, `cubic-bezier(0.4, 0, 0.2, 1)`. In the opening picture each row starts 220 ms after the one before.
- **Everything else:** 120, 200 or 280 ms ([DESIGN.md](./DESIGN.md#shape-elevation-motion)). Nothing loops, bounces or counts up.
- **Reduced motion:** show the finished state at once.

## 5. Assets

"Unknown" means the repo has no record of it. Check it before using the file anywhere new.

**Fonts.** All are SIL OFL 1.1 and live in `apps/web/src/assets/fonts/`, with the licence text beside them. Nothing is fetched from Google at build time.

| Font                      | Files                                           | Loaded in                                                         | Weights       |
| ------------------------- | ----------------------------------------------- | ----------------------------------------------------------------- | ------------- |
| IBM Plex Sans Arabic      | `IBMPlexSansArabic-{Regular,Medium,Bold}.woff2` | `apps/web/src/modules/common/layout/base.tsx`                     | 400, 500, 700 |
| Geist                     | `Geist-Latin.woff2`, `Geist-LatinExt.woff2`     | `base.tsx`, `apps/web/src/assets/styles/globals.css`              | variable      |
| Source Code Pro           | `SourceCodePro-Medium.woff2`                    | `base.tsx`                                                        | 500           |
| Alan Sans                 | `AlanSans-Latin.woff2`, `AlanSans-Arabic.woff2` | `apps/web/src/modules/marketing/home/fonts.ts`, `site.module.css` | 500           |
| IBM Plex Sans Arabic Bold | `IBMPlexSansArabic-Bold.ttf`                    | share images only                                                 | 700           |

Emails use Segoe UI, then Arial, from the reader's device. The widget uses the device's own fonts for code.

**Icons**

| Set or file                                                                                           | Size                      | Source                                                  | Licence                                              |
| ----------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------- | ---------------------------------------------------- |
| lucide-react 1.30.0, through `@workspace/ui-web/icons`                                                | vector, 24 grid           | npm                                                     | ISC; some icons from Feather, as its `LICENSE` lists |
| `packages/ui/shared/src/assets/svg/brand/{apple,discord,facebook,github,google,linkedin,twitter}.svg` | vector; 24, 28 or 48 grid | came with the TurboStarter kit; original source unknown | artwork unknown; the marks belong to their owners    |
| `packages/ui/shared/src/assets/svg/brand/stroke/{android,apple,chrome,edge,firefox}.svg`              | vector, 24 grid           | unknown                                                 | artwork unknown; the marks belong to their owners    |
| `packages/ui/shared/src/assets/svg/flag/united-kingdom.svg`                                           | vector, 64 grid           | came with the TurboStarter kit; original source unknown | unknown                                              |

**Logo files.** The mark was made in Google Stitch, which labelled it as inspired by an existing mark. Its licence is unknown and its trademark check is open (#947).

| File                                                  | Size               | Use                             |
| ----------------------------------------------------- | ------------------ | ------------------------------- |
| `packages/ui/shared/src/assets/svg/logo.svg`          | vector             | The mark, follows the theme     |
| `apps/web/src/modules/common/wordmark.tsx`            | vector             | The name, and mark with name    |
| `apps/web/src/app/icon.svg`                           | vector             | Favicon on a paper tile         |
| `apps/web/src/app/favicon.ico`                        | 16, 32, 48 px      | Favicon for older browsers      |
| `apps/web/src/app/apple-icon.png`                     | 180 × 180          | Apple home screen               |
| `apps/web/public/images/icon-192.png`, `icon-512.png` | 192, 512 px square | App icons                       |
| `apps/web/public/images/icon-maskable-512.png`        | 512 × 512          | App icon the system crops       |
| `apps/web/public/images/logo.png`                     | 180 × 180          | Blog covers                     |
| `apps/web/public/images/logo-ar.png`, `logo-en.png`   | 196 × 72, 238 × 72 | Emails, per language, on paper  |
| `MARK_PATHS` in `apps/web/widget/src/index.ts`        | vector             | "Powered by" line in the widget |

**Images and video.** Made by the team from the product or from code in this repo. No separate licence is recorded.

| File                                                               | Size                                  | Source                                                                                 |
| ------------------------------------------------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------- |
| `apps/web/src/assets/og/og-ar.png`                                 | 1200 × 630                            | `apps/web/scripts/generate-og-ar.mjs`                                                  |
| English share image                                                | 1200 × 630                            | drawn on request by `apps/web/src/lib/og-image.tsx`                                    |
| `apps/web/src/assets/home/{abaya,coffee,flowers,salon}.{mp4,webm}` | 960 × 720, about 7 s                  | films on the home page, approved 2026-12-31; tool and licence unknown                  |
| `apps/web/src/assets/home/*.webp`                                  | stills                                | first and last pictures of the films, and the scene pictures; tool and licence unknown |
| `docs/design/product-video-{15,30}.mp4`                            | 1080 × 1920, 15 and 30 s              | recorded from the app: [product-video.md](./design/product-video.md)                   |
| `docs/design/mirsal-landing/*.webp` (10)                           | 390 × 844 to 1440 × 900; two 720 wide | screenshots of the older landing page; do not reuse                                    |
| `docs/archive/design/audit-2026-12/*.webp` (28)                    | 390 or 1440 px screens                | screenshots from an old design review; do not reuse                                    |
| `apps/web/e2e/__screenshots__/**/*.png` (96)                       | 390 and 1440 px screens               | written by the screenshot tests; not brand images                                      |

The 12 images under `.agents/skills/` belong to a third-party agent skill and are not brand assets.

## 6. Glossary

One word per feature, in the product, help, emails and marketing.
[GLOSSARY.md](../packages/i18n/GLOSSARY.md) adds grammar notes for some of these words.

| EN                          | AR (canonical)       | Rule                                                                                                                       |
| --------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Baynun                      | بَيْنُون             | Brand name. Never write it another way.                                                                                    |
| workspace                   | مساحة العمل          | The tenant (code: `organization`). Never منظمة or مؤسسة.                                                                   |
| agent                       | وكيل                 | First use in marketing: وكيل ذكي, then الوكيل. Never بوت in the product. SEO pages may use بوت / شات بوت in titles and H2. |
| dashboard                   | لوحة التحكم          | Where the team works.                                                                                                      |
| home panel                  | بانتظار متابعتك      | English: "Needs your attention".                                                                                           |
| knowledge                   | المعرفة              | The collection of a workspace's sources.                                                                                   |
| source                      | مصدر                 | A file, link, text or Q&A pair. Long form: مصدر معرفة.                                                                     |
| Q&A pair                    | سؤال وجواب           |                                                                                                                            |
| playground                  | ساحة التجربة         | Add "(Playground)" once in help articles.                                                                                  |
| release                     | إصدار                | A frozen version of the agent.                                                                                             |
| publish                     | نشر                  | Button: انشر.                                                                                                              |
| conversation                | محادثة               | Never دردشة.                                                                                                               |
| visitor / customer          | زائر / عميل          | The person chatting. Use عميل in sentences.                                                                                |
| contact                     | جهة اتصال            | The stored customer profile.                                                                                               |
| inbox                       | صندوق الوارد         | The shared team inbox.                                                                                                     |
| ask for a person            | طلب موظف             | The customer asks and the team continues. Do not use "handoff", "escalation" or تسليم in user-facing text.                 |
| waiting for a teammate      | بانتظار موظف         | Short form for filters and rows. In a heading or a sentence: بانتظار أحد من الفريق. No third form.                         |
| take over / give back       | تولّي / إعادة للوكيل | Buttons: تولّي المحادثة, إعادتها للوكيل.                                                                                   |
| lead                        | عميل محتمل           | Plural: عملاء محتملون (عملاء محتملين as object or after a preposition).                                                    |
| lead capture                | جمع بيانات العملاء   |                                                                                                                            |
| appointment request         | طلب موعد             | Plural: طلبات المواعيد. Never a bare طلب.                                                                                  |
| appointment                 | موعد                 | Only after the team confirms it, or as the page name المواعيد.                                                             |
| channel                     | قناة                 | The website widget is ويدجت الموقع.                                                                                        |
| widget                      | ويدجت                | Define once in onboarding as أيقونة المحادثة على موقعك.                                                                    |
| action (tool)               | إجراء                | A controlled external operation.                                                                                           |
| source of an answer         | the source's name    | A pill with the name only, no label in front. Screen readers hear المصدر.                                                  |
| unanswered question         | سؤال بلا إجابة       | Plural: أسئلة بلا إجابة.                                                                                                   |
| feedback                    | تقييم                | Thumbs up or down on a reply.                                                                                              |
| insight                     | ملاحظة               | رؤى only in analytics headings.                                                                                            |
| instructions                | التعليمات            | The agent's configured behaviour.                                                                                          |
| automatic replies           | الردود الآلية        | Paused: توقفت الردود الآلية. The singular الرد الآلي is the same word. Never "الذكاء متوقف".                               |
| plan / quota                | الخطة / الحد         |                                                                                                                            |
| member / teammate           | عضو / زميل           |                                                                                                                            |
| template message (WhatsApp) | قالب رسالة           |                                                                                                                            |
| business                    | النشاط التجاري       | Never شركة or مؤسسة.                                                                                                       |
| audit log                   | سجل التدقيق          |                                                                                                                            |
| no code                     | بدون برمجة           | Everywhere. Never بدون كود.                                                                                                |

## 7. Microcopy

### 7.1 Rules

1. Say what happened, then what to do. Never blame the user. No "عفوًا" or
   "Oops". The agent's own no-answer reply may start with عذرًا.
2. Buttons are verb + object, sentence case in English, at most 3 words in
   Arabic ("أضف مصدرًا", "Add a source"). One verb per action everywhere:
   أضف for sources, ارفع only for files. One approved exception: the button
   «إضافة إلى المعرفة» under an unanswered question.
3. Destructive actions name the thing and the consequence. The button
   repeats the verb ("احذف الوكيل"), never "نعم" or "OK".
4. Empty state: what will appear here, and one primary action when there is
   something to do.
5. Errors: cause, then fix, then a retry button, plus a short code in mono
   for support. Never show provider names or stack text.
6. Status words are fixed: مسودة / منشور / متوقف (draft / published /
   paused).
7. AI disclosure is mandatory: the widget shows a "وكيل ذكي" chip and a
   takeover says "المحادثة الآن مع [الاسم]".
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
  أجد معلومة موثّقة عن ذلك."

### 7.5 Banned buzzwords

Never in product, marketing, help or email copy, in either language. The
never-say list in §2 also applies.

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

| Type               | AR                                                                                 | EN                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Empty: sources     | لا مصادر بعد. أضف رابط موقعك أو ملفًا ليبدأ الوكيل بالإجابة منه. [أضف مصدرًا]      | No sources yet. Add your website link or a file so the agent can answer from it. [Add a source]                       |
| Empty: inbox       | لا محادثات تنتظرك. ستظهر هنا عندما يطلب عميل التحدث مع موظف.                       | Nothing waiting for you. Conversations appear here when a customer asks for a person.                                 |
| Error: generic     | تعذّر الحفظ. تحقق من اتصالك وحاول مجددًا. [إعادة المحاولة]                         | Couldn't save. Check your connection and try again. [Retry]                                                           |
| Error: quota       | وصلت إلى حد الرسائل لهذا الشهر. توقفت الردود الآلية؛ رقِّ خطتك لاستئنافها. [ترقية] | You've reached this month's message limit. Automatic replies are paused; upgrade to resume. [Upgrade]                 |
| Validation         | أدخل بريدًا صحيحًا مثل name@company.com                                            | Enter a valid email, like name@company.com                                                                            |
| Agent can't answer | عذرًا، لم أجد معلومة موثّقة عن ذلك في المصادر المتاحة.                             | I could not verify that from the available sources.                                                                   |
| Takeover banner    | المحادثة الآن مع [الاسم]. توقفت الردود الآلية. [إعادتها للوكيل]                    | [Name] took over. Automatic replies are paused. [Give back to agent]                                                  |
| Destructive        | حذف الوكيل «متجر الريف»؟ ستُحذف محادثاته ومصادره ولا يمكن التراجع. [احذف الوكيل]   | Delete the agent "Al Reef Store"? Its conversations and sources will be deleted. This can't be undone. [Delete agent] |
| Success            | تم النشر. وكيلك يرد الآن على موقعك.                                                | Published. Your agent is now live on your site.                                                                       |

## 8. Social

Rules for every post, caption, video, story and public reply on Baynun's
social accounts, including drafts written by AI tools. Sections 1-7 still
apply, except that dialect is allowed as §8.1 says. AI tools draft; a person
checks the draft against §8.8 and posts it. Nothing is posted automatically.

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

| Channel   | Say                                                                                                                                            | Do not say                                                         | Why                                                           |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------- |
| X         | الوكيل يرد على عملائك من صفحات متجرك. وإذا ما لقى الجواب في صفحاتك، يقول إنه ما لقاه بدل ما يخمّن، والعميل يقدر يطلب موظف.                     | ذكاء اصطناعي سحري يرد على كل شي بدقة 100%                          | Banned words (§7.5); an absolute promise                      |
| X         | وش أكثر سؤال يوصلك من عملائك؟                                                                                                                  | أفضل بوت خدمة عملاء في السعودية                                    | A superlative we cannot prove; بوت for the product (§6)       |
| Instagram | 3 أسئلة توصلك من عملائك كل يوم، وكيف يرد عليها الوكيل من صفحات متجرك                                                                           | يثق بنا أكثر من 500 متجر                                           | A usage number without proof (`hasCustomerProof`)             |
| Instagram | جرّبناه على أسئلة الشحن والاسترجاع. هذي الردود مثل ما طلعت، ببيانات تجريبية.                                                                   | متوفر الحين على واتساب للأعمال                                     | Not live yet (`whatsappLive`)                                 |
| TikTok    | عميلك يسأل عن الاسترجاع؟ خلني أوريك وش يرد الوكيل.                                                                                             | يشتغل لحاله وما يحتاجك أبدًا                                       | "Full autonomy" (§7.5); the business stays in control (§3)    |
| TikTok    | عندك سؤال يتكرر كل يوم؟ أضفه مع جوابه مرة وحدة، والوكيل يرد فيه على عملائك.                                                                    | عملاؤنا يقولون: مبيعاتي تضاعفت                                     | An invented testimonial and result (`hasCustomerProof`, §7.5) |
| Snapchat  | اليوم نجرّب الوكيل على أسئلة متجر عطور. تابعونا.                                                                                               | جديد: ادفع بمدى وأبل باي داخل بَيْنُون                             | Not live yet (`paymentsLive`)                                 |
| Snapchat  | سألناه سؤال ما له جواب في صفحات المتجر. شوفوا وش قال.                                                                                          | ما يغلط أبدًا                                                      | Banned words (§7.5)                                           |
| LinkedIn  | لماذا يقول وكيل بَيْنُون «لم أجد معلومة موثّقة عن ذلك»؟ لأن إجابة خاطئة واحدة قد تكلّف المتجر عميلًا.                                          | منصة متوافقة مع نظام حماية البيانات الشخصية                        | Compliance wording without a legal review (`pdplReviewed`)    |
| LinkedIn  | We built Baynun for Saudi stores whose customers ask the same questions every day. Here is what we learned testing it on shipping and returns. | Revolutionary native Arabic AI, trusted by hundreds of businesses. | Banned words (§7.5); customer proof (`hasCustomerProof`)      |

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

Words: the never-say list (§2) and the banned buzzwords (§7.5) apply to every
post, caption, hashtag and voice-over.

### 8.4 Product visuals

- Screenshots and screen recordings come from the real product: a real
  workspace with sample data, labelled بيانات تجريبية or "Sample data".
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
text, then add the words in Canva with the brand fonts (§4.2: Geist for Latin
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
