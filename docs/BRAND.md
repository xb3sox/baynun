# Baynun: brand guide

Purpose: the one page for writing or drawing anything for Baynun. Last reviewed: 2026-12-24.

**Status:** message and visual direction A, "Evidence", approved by the owner on 2026-12-24 (#1055).
The shared parts are in the code (#1056), except some cases of the evidence line, listed in [DESIGN.md](./DESIGN.md#evidence-line). The emails follow them too (#1059). The landing page (#1057), inbox (#1058) and wording (#1060) still have to catch up.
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

|                   | Arabic                                                | English                                                        |
| ----------------- | ----------------------------------------------------- | -------------------------------------------------------------- |
| **What we are**   | وكيل ذكي لخدمة العملاء                                | AI customer agent for your website                             |
| **Headline**      | وكيل ذكي يردّ على عملائك، ويضع أمامك ما ينتظر متابعتك | Your AI agent replies to customers. You see what needs you.    |
| **Main button**   | اطلب دعوة للانضمام (اطلب دعوة where space is tight)   | Request an invite                                              |
| **Second button** | شاهد كيف يعمل                                         | See how it works                                               |
| **Footer line**   | وكيل ذكي يخدم عملاءك، وفريقك يُكمل ما بدأه.           | An AI agent for your customers. Your team takes it from there. |

- **Who it is for:** owners of Saudi businesses with 1 to 20 people whose customers use their website. Online stores first, then salons and other service businesses. Clinics wait for legal advice. Stores that depend on Salla or WhatsApp join when those work.
- **Position:** the agent takes a customer's question to the next step on the business's own website. The team sees what needs a person.
- **Promise:** it replies from what you add, and it puts what needs you in front of you.
- **One name:** use "What we are" everywhere. No second category name, and no "AI employee" or موظف ذكي.

**Under the headline**

> على موقعك، يمكنه أن يحفظ رقم جوال العميل، ويسجّل طلب الموعد، ويتبع خطوات طلب الإرجاع التي كتبتها، ويجيب من المعلومات التي أضفتها. وتجد في لوحة التحكم العملاء الذين ينتظرون فريقك، والأسئلة بلا إجابة، وطلبات المواعيد، والعملاء المحتملين الجدد.
>
> On your website, it can save a mobile number, take an appointment request, follow the return steps you wrote and answer from the information you add. Your dashboard shows customers waiting for a person, unanswered questions, appointment requests and new leads.

On a phone:

> يمكنه حفظ رقم الجوال وتسجيل طلب الموعد، ويجيب على موقعك من المعلومات التي أضفتها.
>
> It can save a mobile number, take appointment requests and answer from what you add.

**Other approved lines**

| Where                         | Arabic                                                                                    | English                                                                                                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One-liner; search description | بَيْنُون وكيل ذكي على موقعك، يجيب عملاءك ويسجّل طلبات مواعيدهم، وفريقك يؤكدها ويكمل معهم. | An AI agent for your website. It answers from the information you add, can save contact details and take appointment requests, and your team confirms each one. |
| Page title                    | بَيْنُون: وكيل ذكي لخدمة العملاء على موقعك                                                | Baynun: AI customer agent for your website                                                                                                                      |
| Share image                   | وكيل ذكي على موقعك: يجيب، ويمكنه حفظ رقم الجوال وتسجيل طلب الموعد                         | An AI agent for your website: it answers, and it can save a mobile number and take an appointment request                                                       |

**Proof:** the home panel «بانتظار متابعتك» / "Needs your attention" shows four groups:

1. customers waiting for a person
2. questions the agent could not answer
3. today's appointments
4. new leads to contact

**Section headlines**

| Arabic                                      | English                                                       |
| ------------------------------------------- | ------------------------------------------------------------- |
| يردّ من المعلومات التي أضفتها               | It answers from what you add                                  |
| يسجّل طلب الموعد، وفريقك يؤكده              | It takes the appointment request. Your team confirms.         |
| يتبع الخطوات التي كتبتها                    | It follows the steps you wrote                                |
| يخبر العميل حين لا يجد إجابة، ثم تضيفها أنت | It tells the customer when it has no answer. Then you add it. |

**Before publishing this message:** the live AI model (#136), the worker (#1037), appointment requests on every plan (#1032) and the owner's written claims approval (#121) must be in place. The panel shows only today's appointments until #1054.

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
- **Formal Arabic in the product:** screens, emails, help, legal text, landing copy and the agent's fixed replies.
- **Dialect in two places only:** a customer's words in a sample chat, and [social posts](#81-saudi-dialect-or-msa).
- **No emoji** in the product or on the site.

| Say                                                   | Do not say                              |
| ----------------------------------------------------- | --------------------------------------- |
| "Add a source"                                        | "Magic auto-learning"                   |
| "Test your agent before you publish"                  | "Revolutionary autonomous intelligence" |
| "I could not verify that from the available sources." | "Guaranteed 100% accurate AI"           |
| "Your team confirms the time."                        | "Seamless full autonomy"                |

## 4. Look

Paper, ink and one indigo. Flat surfaces, thin borders, real product examples. One idea carries the brand: **a line from the customer's words to what the team receives.**

### 4.1 Colour

Ratios are WCAG 2, computed from the theme tokens as 8-bit sRGB. Text needs 4.5:1; lines and control edges need 3:1.

| Role and token                      | Light                                | Dark                                 | Use                                        | Contrast, light / dark                         |
| ----------------------------------- | ------------------------------------ | ------------------------------------ | ------------------------------------------ | ---------------------------------------------- |
| Paper `background`                  | `#F7F5F0` `oklch(0.97 0.007 88.6)`   | `#141416` `oklch(0.192 0.004 286)`   | Page, panels, messages on sand             | with ink 16.89 / 16.89                         |
| Ink `foreground`                    | `#141416` `oklch(0.192 0.004 286)`   | `#F7F5F0` `oklch(0.97 0.007 88.6)`   | Text                                       | on sand 14.77 / 12.38; on tint 15.58 / 13.75   |
| Soft ink `muted-foreground`         | `#5D5952` `oklch(0.466 0.012 81.8)`  | `#ADA9A2` `oklch(0.736 0.011 81.8)`  | Labels, times, captions                    | on paper 6.39 / 7.86; on sand 5.59 / 5.77      |
| Sheet `muted`                       | `#F1EEE7` `oklch(0.95 0.01 87.5)`    | `#1C1C20` `oklch(0.228 0.008 285.8)` | App frame, the inbox record column         | with soft ink 6.01 / 7.26                      |
| Sand `secondary`                    | `#EAE6DD` `oklch(0.926 0.013 86.8)`  | `#2E2E34` `oklch(0.304 0.011 285.7)` | Customer's messages, page bands, hover     | with ink 14.77 / 12.38                         |
| Indigo `primary`                    | `#2B2788` `oklch(0.349 0.155 276.5)` | `#A3A2FF` `oklch(0.75 0.133 283.2)`  | Main button, links, focus, evidence line   | on paper 11.02 / 8.03; on sand 9.64 / 5.89     |
| Text on indigo `primary-foreground` | `#F7F5F0` `oklch(0.97 0.007 88.6)`   | `#0D006A` `oklch(0.243 0.16 269.7)`  | Main button label                          | 11.02 / 7.48                                   |
| Tint `ai`                           | `#ECEBF6` `oklch(0.944 0.015 290.3)` | `#222150` `oklch(0.278 0.084 280.4)` | Agent's messages, the team's record        | with indigo 10.17 / 6.54                       |
| Selected `accent`                   | `#ECEBF6` `oklch(0.944 0.015 290.3)` | `#26255A` `oklch(0.298 0.093 280)`   | The open row                               | with ink 15.58 / 12.90                         |
| Amber `warning`                     | `#8A5A1A` `oklch(0.509 0.099 69.3)`  | `#E2B56E` `oklch(0.798 0.103 77.8)`  | A customer is waiting; internal notes      | on paper 5.42 / 9.70                           |
| Amber tint (new)                    | `#ECE6DB`                            | `#29241F`                            | Waiting row, internal note                 | with amber 4.75 / 8.10; with ink 14.81 / 14.11 |
| Green `success`                     | `#2E6049` `oklch(0.447 0.067 162)`   | `#86C9A8` `oklch(0.782 0.083 162.3)` | Done, connected                            | on paper 6.68 / 9.58                           |
| Red `destructive`                   | `#BA1A1A` `oklch(0.506 0.193 27.7)`  | `#FFB4AB` `oklch(0.838 0.089 26.8)`  | Errors, delete                             | on paper 5.93 / 10.84                          |
| Control edge `input`                | `#858076` `oklch(0.6 0.016 82.8)`    | `#797982` `oklch(0.58 0.014 285.7)`  | Edge of a field, button or tag             | on paper 3.60 / 4.27; on sand 3.15 / 3.13      |
| Hairline `border`                   | `#E2DDD4` `oklch(0.899 0.013 82.4)`  | `#2A2A30` `oklch(0.287 0.011 285.7)` | Dividers only, never a control's only edge | on paper 1.24 / 1.29                           |
| Panel edge (new)                    | `#B3AFA7`                            | `#515157`                            | Outline of a product panel; decorative     | on paper 2.01 / 2.33                           |
| Indigo band `--stage-indigo`        | `#2B2788` `oklch(0.349 0.155 276.5)` | `#1F1D5C` `oklch(0.278 0.109 278)`   | Inbox picture and closing band             | with paper 11.02 / 13.88                       |

- **Amber tint** is 10% `warning` in `background`. **Panel edge** is 60% `input` in `background`. Both mix in sRGB.
- **One meaning each:** amber means waiting, or a note only the team sees (dashed edge and a label); tint means the agent or the team's record, sand means the customer. Colour never carries a status without a word.
- **Dark mode:** the approved mockups are light only. Dark values are today's tokens in the same roles; look at each dark screen before it ships.

### 4.2 Type

| Script or use               | Typeface             | Weights                     |
| --------------------------- | -------------------- | --------------------------- |
| Arabic                      | IBM Plex Sans Arabic | 400, 500, 600, 700          |
| Latin text, and all numbers | Commissioner         | 400 to 700, tabular numbers |
| Latin headings              | Albert Sans          | 600                         |
| Codes and IDs for support   | Source Code Pro      | 500                         |

Numbers inside a large heading or price use the Latin heading typeface.

| Role                                    | Desktop            | Phone                          | Line height | Weight |
| --------------------------------------- | ------------------ | ------------------------------ | ----------- | ------ |
| Page headline (h1)                      | 4.75rem            | 2 to 2.75rem (`9.7vw`)         | 1.42 / 1.22 | 700    |
| Heading on the inbox band               | 3.5rem             | 1.5 to 2.25rem (`7.6vw`)       | 1.32        | 700    |
| Section heading (h2)                    | 3.25rem            | 2.125rem                       | 1.32        | 700    |
| Closing line                            | 2.875rem           | 1.4 to 1.75rem (`7.1vw`)       | 1.5         | 600    |
| Customer's words in the opening picture | 2rem               | 0.8125 to 1.0625rem (`3.85vw`) | 1.5         | 500    |
| Same words in the team's record         | 1.5rem             | 0.8125 to 1.0625rem (`3.85vw`) | 1.5         | 600    |
| Section text                            | 1.1875rem          | 1.0625rem                      | 1.7         | 400    |
| Page text                               | 1.0625rem          | 1.0625rem                      | 1.7         | 400    |
| App: conversation or list title         | 1.1875 to 1.25rem  | 1.0625rem                      | 1.4         | 600    |
| App: message                            | 1.125rem           | 1rem                           | 1.6         | 400    |
| App: text and controls                  | 1rem               | 1rem                           | 1.6         | 400    |
| App: labels and previews                | 0.875 to 0.9375rem | 0.875 to 0.9375rem             | 1.5         | 400    |
| App: times and tags                     | 0.8125rem          | 0.8125rem                      | 1.5         | 400    |

- **Nothing smaller than 0.8125rem** (13 px).
- **Between desktop and phone:** below 1280 px, h1 is `6vw` and h2 2.625rem. Below 940 px, h1 is 2.125 to 3.5rem (`7.4vw`) and h2 2.125rem. On laptops up to 820 px tall, h1 is 4rem.
- **Weight 700** is for Arabic headings. Latin headings stay at 600; the mockups draw no English page.
- **Colour in the headline:** ink, with only ما ينتظر متابعتك / "what needs you" in indigo. Other headings are one colour.
- **No small label above a heading.** Never letter-space Arabic.

### 4.3 Spacing and radius

- **Spacing:** steps of 4 px. Use 8 inside a group, 16 inside a section and 24 between blocks.
- **Page:** content 1240 px wide. Side margins 40 px, or 20 px below 600 px. Sections have 104 to 112 px above and below, or 72 to 80 px below 940 px.
- **Radius:** 6 px on everything, with three exceptions:
  - tags and menu items: 4 px
  - chat bubbles: 14 px, with a 3 px corner at the top on the speaker's side
  - counts, avatars, chips and the source pill: fully round
- **Depth:** borders and surface colour. No drop shadows, gradients, glow or patterns.

### 4.4 The evidence line

It joins the customer's own words to the same words in what the team receives.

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
| Inbox, 1024 px and wider        | 3 px            | 4 px               | Straight into the record column: 316 px wide, 280 px below 1240 px, 24 px inside it                       |
| Inbox, below 1024 px            | 3 px            | 4 px               | The record sits 8 px under the message, 24 px in; an elbow 12 px in from the start side joins them        |

**Rules**

- Both ends use line height 1.5 and share one baseline. Draw the underline on the text itself, so it follows wrapping and zoom.
- **More words after the last kept one:** in the inbox, drop 22 px from the start of each kept word, then run the thin line under the bubble. Never rule words that were not kept.
- **Several fields from one message:** on wide screens each kept phrase drops straight down into the field it fills. Below 680 px the records stack on the rail and share one line.
- **The whole conversation:** an elbow leaves the side of the customer's first message, passes the replies and ends under «المحادثة كاملة». Underline only that landing text, not the message.
- **Wrapped message in the opening picture on a phone:** only the last line carries the underline and the join. Kept words on the line above are weight 700.
- **Direction:** customer on the start side, record on the end side. Right to left in Arabic, left to right in English.
- **Waiting state, inbox:** «أكلم موظف» joins to «بانتظار أحد من الفريق» in amber. Below 1024 px, drop this line and underline; the header and the notice in the chat already say it.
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

| Part              | Rule                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Buttons**       | 48 px tall on the site, 40 px in the app, at least 44 px on phones. Text weight 600 for main, 500 in the app for others. One main button per view. |
| Main              | Indigo fill, paper text. Hover mixes in 10% `#F7F5F0`: label contrast 8.48 light, 8.09 dark.                                                       |
| Second            | `input` edge, no fill. Hover is sand.                                                                                                              |
| On the band       | Paper fill, indigo text, 64 px tall (56 px on phones). Hover is tint.                                                                              |
| **Fields**        | 40 px tall, 44 px on phones, paper fill, `input` edge, 6 px radius. A visible label, or an accessible name in a search field.                      |
| **Focus**         | 2 px solid indigo outline, 2 px away. Paper outline on the indigo band.                                                                            |
| **Tags**          | 22 px tall, `input` edge, 4 px radius, 0.8125rem at 600. No fill.                                                                                  |
| **Chips**         | Suggested questions and filters. `input` edge, fully round. Selected: `accent` fill.                                                               |
| **Source pill**   | 44 px tall, `input` edge, fully round, page icon and name.                                                                                         |
| **Counts**        | 22 px round, or 28 px for the panel total on a computer. Amber for waiting; indigo for unread and for the panel total; sand for other totals.      |
| **Status**        | A word in the status colour, with an icon in rows. Tables may use the tinted `Badge`.                                                              |
| **Rows**          | Name, time, one-line preview, status. Hairline between rows. Waiting customers first, longest wait on top.                                         |
| Waiting row       | Amber tint, a 4 px amber bar at the start edge, two-line preview, name at 700.                                                                     |
| Open row          | `accent` fill. If that customer is also waiting, the amber bar stays.                                                                              |
| **Messages**      | Customer: sand, start side. Agent: tint, end side. Teammate: paper with an ink edge. On a sand band the customer's bubble is paper.                |
| **Internal note** | Amber tint, 1 px dashed amber edge, 6 px radius, and the label «ملاحظة داخلية».                                                                    |
| **Empty states**  | One icon, one or two short sentences that say what will appear here, and one button when there is something to do. No illustration.                |

### 4.6 Icons, images and motion

- **Icons:** lucide only, except company logos such as Google on sign-in (§5). Size: 20 px, at the default stroke (1.67 px at that size). 15 to 18 px beside small text. Arrows and send mirror in Arabic; checks, clocks and logos do not. Every icon-only button has a name.
- **Images:** the product, with Arabic sample data. The site may redraw a product screen in HTML if it matches the product; label it مثال توضيحي / "Example". Social posts use real captures only ([8.4](#84-product-visuals)).
- **Never:** stock photos, 3D shapes, sparkles, robots, invented logos, or gradients and patterns as decoration.
- **Sample people:** made-up names, and phone numbers with hidden digits: `05• ••• 1234`.
- **The line:** 550 ms on the site, 500 ms in the inbox, `cubic-bezier(0.4, 0, 0.2, 1)`. In the opening picture each row starts 220 ms after the one before.
- **Everything else:** 120, 200 or 280 ms ([DESIGN.md](./DESIGN.md#shape-elevation-motion)). Nothing loops, bounces or counts up.
- **Reduced motion:** show the finished state at once.

## 5. Assets

"Unknown" means the repo has no record of it. Check it before using the file anywhere new.

**Fonts.** Licence of the first four: SIL OFL 1.1, read from the Google Fonts catalogue on 2026-12-24.

| Font                      | Where                                                                      | Source                         | Size               | Licence                                                |
| ------------------------- | -------------------------------------------------------------------------- | ------------------------------ | ------------------ | ------------------------------------------------------ |
| IBM Plex Sans Arabic      | `apps/web/src/modules/common/layout/base.tsx`                              | Google Fonts, fetched at build | 400, 500, 600, 700 | OFL 1.1                                                |
| Commissioner              | same file                                                                  | Google Fonts, fetched at build | variable           | OFL 1.1                                                |
| Albert Sans               | same file                                                                  | Google Fonts, fetched at build | variable           | OFL 1.1                                                |
| Source Code Pro           | same file                                                                  | Google Fonts, fetched at build | 500                | OFL 1.1                                                |
| IBM Plex Sans Arabic Bold | `apps/web/src/assets/fonts/IBMPlexSansArabic-Bold.ttf` (share images only) | IBM                            | 247 KB             | OFL 1.1, text in `IBMPlexSansArabic-OFL.txt` beside it |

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

| File                                                    | Size                                  | Source                                                               |
| ------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------- |
| `apps/web/src/assets/og/og-ar.png`                      | 1200 × 630                            | `apps/web/scripts/generate-og-ar.mjs`                                |
| English share image                                     | 1200 × 630                            | drawn on request by `apps/web/src/lib/og-image.tsx`                  |
| `apps/web/public/media/product-demo{,-dark}.{mp4,webm}` | 960 × 540, 20 s                       | recorded from the app: [product-video.md](./design/product-video.md) |
| `apps/web/public/media/product-demo{,-dark}.webp`       | 960 × 540                             | still from the same recording                                        |
| `docs/design/product-video-{15,30}.mp4`                 | 1080 × 1920, 15 and 30 s              | same recording, social cuts                                          |
| `docs/design/mirsal-landing/*.webp` (10)                | 390 × 844 to 1440 × 900; two 720 wide | screenshots of the older landing page; do not reuse                  |
| `docs/archive/design/audit-2026-12/*.webp` (28)         | 390 or 1440 px screens                | screenshots from an old design review; do not reuse                  |
| `apps/web/e2e/__screenshots__/**/*.png` (96)            | 390 and 1440 px screens               | written by the screenshot tests; not brand images                    |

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
text, then add the words in Canva with the brand fonts (§4.2: Albert Sans for Latin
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
