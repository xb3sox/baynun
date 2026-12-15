# Copy, marketing site, SEO and trust audit (prefix MKT)

> **Archived 2026-12-15 (#843).** Historical record of the 2026-11-29 pre-launch audit. Replaced by: open findings as GitHub issues, the security register [docs/audit/07-security-register.md](../../audit/07-security-register.md) and the decisions log [docs/DECISIONS.md](../../DECISIONS.md).

**Summary**

1. Old wasil's landing copy is honest and well-governed (docs/archive/MARKETING_HONESTY.md, GLOSSARY.md, 1,920-key parity). It is the best asset to port. Relluma's marketing site is still the TurboStarter template (EN/ES only, "$1M startup" hero, sample blog posts, placeholder legal text).
2. Biggest structural SEO bug: wasil serves one URL (`/`) and picks language from a cookie. No `/ar` URLs, no hreflang, canonical `/`, default EN. Arabic search traffic cannot be captured.
3. Trust pages are the launch gap: privacy/terms are one-paragraph drafts; no refund, cookie, sub-processors, security, PDPL, ZATCA pages. All need human/legal sign-off.
4. A handful of claims exceed what the product can prove ("never invents", "full isolation", unsourced competitor comparison). Rewrites below.
5. Messaging drifted from "Arabic-first" to "global" (ISSUE-133). Chatbase cannot match Arabic-first plus PDPL plus WhatsApp plus Saudi payments; lead with that.

Not verified: competitor facts (Chatbase etc.) were not fetched; marked "unverified". Live site/domain `wasil.ai` not checked. 2FA, audit-log, isolation claims assumed from wasil code (`src/app/api/auth/2fa`), not re-tested in relluma.

---

## 1. Copy audit

### Findings

| ID     | Sev | Finding                                                                                                                                        | Evidence                                                                                                                                                                                                                                              | Fix                                                                                                                          |
| ------ | --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| MKT-01 | P0  | Single URL, cookie language, canonical `/`, EN default: no indexable Arabic pages, no hreflang                                                 | `wasil/src/app/layout.tsx:44-60` (cookie `wasil_lang`, `canonical:"/"`); `sitemap.ts` lists 4 URLs; relluma `packages/i18n/src/config.ts:8` locales `["en","es"]`                                                                                     | Locale-prefixed routes `/ar`, `/en` on relluma `[locale]`; add `ar` locale; hreflang + x-default                             |
| MKT-02 | P0  | Relluma marketing is template content                                                                                                          | `relluma/apps/web/src/app/[locale]/(marketing)/page.tsx` (Hero/Features/Testimonials/Newsletter); `packages/i18n/src/translations/en/marketing.json` ("This could be your very own $1M startup", iOS/Android/Chrome extension); blog = 2 sample posts | Replace with ported wasil landing + wasil copy; delete sample blog, newsletter, testimonials                                 |
| MKT-03 | P0  | Legal pages are placeholders                                                                                                                   | wasil `marketing.ts:463-467` (one paragraph, "مسودة", "آخر تحديث: نوفمبر 2025" stale vs today 2026-11); relluma `packages/cms/.../privacy-policy/en.mdx` says "starting point — replace with counsel-reviewed language"                               | Human legal drafting; see section 5                                                                                          |
| MKT-04 | P1  | Overclaims                                                                                                                                     | see table below                                                                                                                                                                                                                                       | Rewrite                                                                                                                      |
| MKT-05 | P1  | Competitor comparison unsourced                                                                                                                | `marketing.ts` cmpS2O "رصيد دولار ورسوم إضافية", cmpS5O "عرض خلف نموذج أو اجتماع", cmpS1O "طبقة ترجمة عامة"; generic "global platforms" = veiled Chatbase claims, unverified                                                                          | Name competitors only with dated, linked public sources; drop what cannot be sourced; human review                           |
| MKT-06 | P1  | Feature claims tied to launch state with no registry                                                                                           | WhatsApp "قيد الاعتماد", payments "الدفع الإلكتروني قريبًا", ZATCA absent (MARKETING_HONESTY.md table). Relluma launch scope makes these live; copy must flip in one change                                                                           | Single `claims.ts` flag file (whatsappLive, paymentsLive, zatcaLive) driving copy + JSON-LD; test pins                       |
| MKT-07 | P1  | Pricing conflict between repos                                                                                                                 | wasil `plans.ts`: Trial / 149 / 449 / 999 SAR, 14-day trial. relluma `LANDING_PAGE_AND_MARKETING.md` §5: Free / $29 / $99 / Custom (Chatwoot, Qdrant, SAML)                                                                                           | Owner decision; SAR-first, VAT-inclusive display for Saudi B2B; drop Qdrant/Chatwoot/SAML names from copy                    |
| MKT-08 | P1  | FAQ is 6 one-liners, misses the real objections                                                                                                | `FAQ_KEYS` (6). faqA1 does not answer the dialect question                                                                                                                                                                                            | 14-question FAQ (section 2.4)                                                                                                |
| MKT-09 | P1  | Terminology split: hero says "موظف ذكي" (AI employee), product says "وكيل" (agent); features say "إنشاء بدون كود" while chip says "بدون برمجة" | `marketing.ts` heroTitle1, trustNoCode, feature3Title                                                                                                                                                                                                 | One rule: marketing may use "موظف ذكي" only as the metaphor in headline; every noun after is "وكيل"; "بدون برمجة" everywhere |
| MKT-10 | P1  | SEO metadata thin                                                                                                                              | JSON-LD only on `/` (`lib/server/seo.ts`); no per-page OG; one static `/og.png`; relluma `opengraph-image.png` is template; sitemap no lastmod/alternates (relluma sitemap has alternates, wasil none)                                                | Section 4                                                                                                                    |
| MKT-11 | P1  | Emails minimal, no brand voice, no lifecycle set                                                                                               | `wasil/src/lib/server/email.ts:32-70` (4 templates: verify, reset, invite x2; footer "Wasil AI — واصل AI"; no support address, no logo)                                                                                                               | Section 3.5; lifecycle emails                                                                                                |
| MKT-12 | P1  | No security/trust page though app claims 2FA, audit log, isolation                                                                             | landing `cap*`, faqA5; relluma MK-05 open                                                                                                                                                                                                             | Trust page with claims limited to verified controls                                                                          |
| MKT-13 | P1  | Social proof is nil; testimonials were removed (correct) but nothing replaced beyond product mocks                                             | ISSUE-133                                                                                                                                                                                                                                             | Human: recruit 3 design-partner quotes with permission; until then keep "sample data" captions                               |
| MKT-14 | P2  | Repetition: "24/7" in hero, night band, facts, meta, login; "ابدأ مجانًا" 5x                                                                   | `marketing.ts`                                                                                                                                                                                                                                        | One 24/7 home (hero), vary CTAs by section                                                                                   |
| MKT-15 | P2  | Positioning drift to generic "global AI employee"                                                                                              | ISSUE-133 removed Saudi/Arabic-first identity                                                                                                                                                                                                         | Reposition (2.1)                                                                                                             |
| MKT-16 | P2  | Help center is bilingual but not indexed per language, no article pages                                                                        | `wasil/src/app/help/page.tsx` single page with accordion                                                                                                                                                                                              | One URL per article under `/ar/help/...`                                                                                     |

### Weakest lines and rewrites

| #   | File:key           | Current                                                                    | Problem                                                                      | Rewrite AR                                                                                                                                         | Rewrite EN                                                                                                                                                           |
| --- | ------------------ | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | marketing.ts faqA2 | "أضف روابط أو أسئلة أو نصًا — يجيب منها فقط، ولا يخترع." / "never invents" | Absolute claim; no model can promise it (relluma BRAND bans "100% accurate") | "أضف روابطك وملفاتك وأسئلتك — يجيب من مصادرك، وإن لم يجد الجواب يقول ذلك ويحوّلك لفريقك."                                                          | "Add your links, files and Q&A. It answers from your sources, and when it can't find the answer it says so and hands off to your team."                              |
| 2   | faqA5              | "عزل كامل للبيانات، وصلاحيات دقيقة، وسجل تدقيق."                           | "Full isolation" unverifiable; no where/how                                  | "بيانات كل نشاط معزولة عن غيره، وللفريق صلاحيات بأدوار، وكل تغيير مهم يُسجَّل. اقرأ صفحة الأمان."                                                  | "Each workspace's data is separated from every other, team access is role-based, and important changes are logged. Read the security page."                          |
| 3   | faqA1              | "يفهم الفصحى والعربية الشائعة"                                             | Does not answer the dialect question                                         | "يفهم الفصحى واللهجات الشائعة ومنها السعودية والخليجية، ويرد بلهجة بيضاء قريبة من عميلك. جرّبه بنفسك بأسئلة عملائك." (only after eval on Gulf set) | "Understands Modern Standard Arabic and common dialects including Saudi and Gulf, and replies in clear, natural Arabic. Test it with your own customers' questions." |
| 4   | feature1Title      | "ذكاء عربي أصلي"                                                           | Claim with no evidence; "أصلي" is a calque of "native"                       | "عربي من الأساس: واجهة وردود من اليمين لليسار" or evidence-backed "مُختبَر على أسئلة عملاء سعوديين"                                                | "Built Arabic-first: right-to-left product, natural Arabic replies"                                                                                                  |
| 5   | footerTagline      | "نحوّل محادثات عملائك إلى نتائج."                                          | Generic, "نتائج" empty                                                       | "كل سؤال من عميلك يصل لجواب، أو لموظف يتولاه."                                                                                                     | "Every customer question gets an answer, or a person who owns it."                                                                                                   |
| 6   | cmpTitle           | "واصل مقابل المنصات العالمية"                                              | Veiled attack, unverifiable                                                  | "لماذا واصل لنشاطك في السعودية" (reasons, not rivals)                                                                                              | "Why Wasil for Gulf businesses"                                                                                                                                      |
| 7   | cmpS2O             | "رصيد دولار ورسوم إضافية"                                                  | Unsourced about others                                                       | Remove or cite dated pricing page                                                                                                                  | Remove or cite dated pricing page                                                                                                                                    |
| 8   | heroSub            | "مدرّب على معرفتك ويجيد العربية والإنجليزية — يلتقط العملاء المحتملين…"    | Reads as a feature list; doesn't say the outcome or the channel              | See hero options below                                                                                                                             |                                                                                                                                                                      |
| 9   | trustReady         | "على موقعك خلال 5 دقائق"                                                   | Fine for website; ensure not read as WhatsApp                                | "ضع الوكيل في موقعك خلال 5 دقائق (واتساب بخطوات إضافية)"                                                                                           | "On your website in 5 minutes (WhatsApp takes a few more steps)"                                                                                                     |
| 10  | allDoneTitle       | "أحسنت — اكتمل الإعداد"                                                    | Gendered praise ("أحسنتَ"), tonal                                            | "اكتمل الإعداد. وكيلك جاهز."                                                                                                                       | "Setup complete. Your agent is live."                                                                                                                                |
| 11  | cmpSub             | "وفق ما تعلنه المنصات العالمية."                                           | Vague attribution                                                            | "مقارنة بتاريخ [شهر/سنة]، من صفحات الأسعار المنشورة."                                                                                              | "Compared on [date], from published pricing pages."                                                                                                                  |
| 12  | showRow2Title      | "واتساب جاهز للربط"                                                        | True now; false at launch if live                                            | After launch: "واتساب ثنائي الاتجاه — رد وتسليم لفريقك"                                                                                            | "Two-way WhatsApp — reply, hand off, resume"                                                                                                                         |

### Arabic quality notes

- Mostly natural, short, imperative, masculine-generic (acceptable in Saudi B2B). Keep imperative forms ("ابدأ"، "أضف") so gender never shows. Avoid "أحسنت/أهلاً بك" style.
- Good: bidi hygiene (LRM, ASCII hyphen in ranges), `ar-SA-u-nu-latn` Latin digits and Gregorian dates (`src/lib/format.ts`). Keep Latin digits; use "ر.س" suffix consistently ("449 ر.س").
- Calques to fix: "الذكاء متوقف مؤقتًا" -> "الرد الآلي متوقف"; "ساحة التجربة" -> keep (glossary), but add "(Playground)" once in help; "ويدجت" -> keep, define as "أيقونة المحادثة على موقعك" in onboarding; "عملاء محتملين" is right.
- Unresolved: glossary bans "بوت" but Saudi buyers search "بوت واتساب" / "شات بوت". Keep "وكيل" in product, but SEO pages must use "شات بوت" and "بوت" in titles and H2 (section 4).
- `faqQ1` should name Saudi/Gulf dialects only after an evaluation set exists (human/eval dependency).

### English quality

- Clear, plain. Fix: "hands off to your team" good; "AI employees" is the hero badge but "agent" in app (see MKT-09). Em-dash density high in the dict: limit to one per paragraph. Sentence-case buttons.

---

## 2. Messaging

### 2.1 Positioning sentence

**EN:** Wasil is the AI customer-service agent for Gulf businesses: it answers in natural Arabic on your website and WhatsApp, captures leads and bookings, and hands the conversation to your team when it should.
**AR:** واصل وكيل ذكي لخدمة العملاء مصمَّم لنشاطك في الخليج: يرد بعربية سليمة على موقعك وواتساب، يلتقط العملاء المحتملين والمواعيد، ويسلّم المحادثة لفريقك عند الحاجة.

### 2.2 Hero options (headline / sub / CTA)

| #   | AR headline                                      | AR sub                                                                             | AR CTA                    | EN headline                                     | EN sub                                                                                                           | EN CTA             |
| --- | ------------------------------------------------ | ---------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------ |
| A   | عملاؤك يسألون، وواصل يجيب بالعربية               | يرد على موقعك وواتساب من مصادرك، يلتقط العملاء المحتملين، ويسلّم لفريقك متى احتجت. | جرّب الوكيل مباشرة        | Your customers ask. Wasil answers in Arabic.    | Replies on your site and WhatsApp from your own content, captures leads, and hands off to your team when needed. | Try the live agent |
| B   | موظف خدمة عملاء لا ينام                          | يجيب من معلوماتك، يحجز المواعيد، ويحوّل لموظف عند أي سؤال خارج معرفته.             | ابدأ مجانًا لمدة 14 يومًا | A support teammate that never sleeps            | Answers from your content, books appointments, and hands off to a person when it doesn't know.                   | Start 14 days free |
| C   | واتساب وموقعك في صندوق واحد، بعربية يفهمها عميلك | وكيل ذكي وصندوق وارد مشترك: أجب آليًا، وتدخّل بنقرة.                               | أنشئ وكيلك                | One inbox for WhatsApp and your site, in Arabic | An AI agent plus a shared inbox: automate answers, step in with one click.                                       | Create your agent  |

Recommend A for launch (ties to demo CTA already built); B for paid search; C once two-way WhatsApp is live.
Trust line under CTA (all true today): "بدون بطاقة · 14 يومًا · عربي وإنجليزي" / "No card · 14 days · Arabic and English".

### 2.3 The five sections that matter and what each must prove

1. **Live demo (hero):** a real answer with a visible source in under 10 seconds. Proves it works and is grounded. Keep the "scripted vs real" captions.
2. **Arabic proof:** side-by-side of the same question in Saudi dialect, answered correctly, vs an English-first tool's translation. Proves Arabic quality. Requires an eval set (human). No claim without it.
3. **WhatsApp + handoff:** a conversation moving from AI to a human in the inbox and back. Proves two-way WhatsApp and control. Show only when live (MKT-06).
4. **Pricing in SAR, VAT-inclusive, no credit system:** proves no surprises. Include "what happens at the limit".
5. **Trust and data:** where data is stored, sub-processors, PDPL controls, export/delete, role-based access. Proves safety. Only verified items.
   (Supporting: how it works in 4 steps; solutions by vertical; FAQ.)

### 2.4 Objections and answers (FAQ set, AR first)

| Objection                 | Answer to give (must be true)                                                                                                                                                                                                                        |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Price                     | "من 149 ر.س شهريًا، شامل الضريبة [after decision]. لا أرصدة ولا رسوم لكل رد. عند بلوغ الحد نُنبّهك ولا نوقف عملاءك دون إذنك." (needs billing behavior confirmed)                                                                                     |
| Arabic quality            | Show the dialect demo; "جرّبه بأسئلة عملائك قبل أن تشترك"; state the languages tested.                                                                                                                                                               |
| Data residency / PDPL     | State exactly: hosting region, model provider, sub-processors list, retention, export/delete. Until verified: "نوفّر أدوات التصدير والحذف والاحتفاظ؛ التفاصيل في صفحة الخصوصية." Never "متوافق مع PDPL" until legal sign-off (MARKETING_HONESTY.md). |
| Setup effort              | "سطر واحد لموقعك. واتساب يحتاج حساب Meta Business وتوثيقًا، وقد يستغرق أيامًا — نرشدك خطوة بخطوة." Honest time for Meta verification.                                                                                                                |
| WhatsApp                  | Official Cloud API, template messages, 24-hour window, costs billed by Meta separately (state it). Link to onboarding guide.                                                                                                                         |
| Hallucination             | "يجيب من مصادرك فقط ويعرض المصدر، وإن لم يجد يحوّل لفريقك" (no absolutes).                                                                                                                                                                           |
| Lock-in                   | Export conversations and leads (CSV); cancel anytime (needs terms).                                                                                                                                                                                  |
| Who answers if it's wrong | Handoff + owner review + test before publishing (playground).                                                                                                                                                                                        |

---

## 3. Microcopy standard (app)

### 3.1 Rules

1. Say what happened, then what to do. Never blame the user. No "عفوًا/Oops".
2. Buttons are verb + object ("أضف مصدرًا", "Add a source"), sentence case in EN, max 3 words AR. Same verb for same action everywhere (إضافة vs رفع: "أضف" for sources, "ارفع" only for files).
3. Destructive: name the thing and consequence ("حذف الوكيل «متجر الريف»؟ ستُحذف محادثاته ومصادره ولا يمكن التراجع."). Button repeats verb ("احذف الوكيل"), never "نعم".
4. Empty state = one sentence of value + one primary action. No illustration-only states.
5. Errors: cause, then fix, then retry button; include a short code in mono for support. Never expose provider names or stack text.
6. Status words are fixed: مسودة / منشور / متوقف (draft / published / paused); "بانتظار موظف" for handoff pending.
7. Numerals: Latin digits in both languages, ranges with ASCII hyphen, "ر.س" after the amount, wrap phone/URL/email in `dir=ltr`.
8. Voice: calm, direct, no exclamation marks except success celebration (max one per flow); no buzzwords (relluma BRAND.md §2.2: no "magic", "revolutionary", "100% accurate").
9. AI disclosure strings are mandatory in the widget ("وكيل ذكي" chip) and in handoff ("يتولى الآن [اسم]").
10. Every new EN string ships with AR in the same PR (wasil parity check `scripts/i18n-check.ts`). Port that check to relluma.
11. AR plural/gender: use imperative or noun forms to avoid gender; use ICU plurals for counts (1 / 2 / 3-10 / 11+).

### 3.2 Examples

| Type                   | AR                                                                                 | EN                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Empty: sources         | لا مصادر بعد. أضف رابط موقعك أو ملفًا ليبدأ الوكيل بالإجابة منه. [أضف مصدرًا]      | No sources yet. Add your website link or a file so the agent can answer from it. [Add a source]       |
| Empty: inbox           | لا محادثات تنتظرك. ستظهر هنا عندما يطلب عميل التحدث لموظف.                         | Nothing waiting for you. Conversations appear here when a customer asks for a person.                 |
| Empty: leads           | لم نلتقط عملاء محتملين بعد. فعّل جمع البيانات في إعدادات الوكيل. [فتح الإعدادات]   | No leads yet. Turn on lead capture in agent settings. [Open settings]                                 |
| Error: generic         | تعذّر الحفظ. تحقق من اتصالك وحاول مجددًا. [إعادة المحاولة]                         | Couldn't save. Check your connection and try again. [Retry]                                           |
| Error: quota           | وصلت إلى حد الرسائل لهذا الشهر. الردود الآلية متوقفة؛ رقّ خطتك لاستئنافها. [ترقية] | You've reached this month's message limit. Automatic replies are paused; upgrade to resume. [Upgrade] |
| Error: WhatsApp window | انتهت نافذة الـ24 ساعة. أرسل قالب رسالة معتمدًا لبدء المحادثة.                     | The 24-hour window has closed. Send an approved template message to restart the chat.                 |
| Validation             | أدخل بريدًا صحيحًا مثل name@company.com                                            | Enter a valid email, like name@company.com                                                            |
| Agent can't answer     | لم أجد هذا في المعلومات المتاحة. سأحوّلك إلى أحد الموظفين.                         | I couldn't find that in the available information. I'll connect you with a team member.               |
| Handoff banner         | [الاسم] تولّى المحادثة. الرد الآلي متوقف. [أعد التحكم للوكيل]                      | [Name] took over. Automatic replies are paused. [Give back to agent]                                  |
| Success                | تم النشر. وكيلك يرد الآن على موقعك.                                                | Published. Your agent is now live on your site.                                                       |

### 3.3 Onboarding steps (target 5, from wasil's 7)

1 أنشئ وكيلك · 2 أضف مصدرًا · 3 جرّبه في ساحة التجربة · 4 انشر على موقعك · 5 اربط واتساب (اختياري، "ادعُ فريقك" ينتقل للإعدادات). Wasil's existing step copy (`dicts/onboarding.ts`) is good; trim descriptions to one line each.

### 3.4 Glossary (merged: wasil GLOSSARY.md law + relluma PRD terms)

| EN                          | AR (canonical)       | Note                                                                       |
| --------------------------- | -------------------- | -------------------------------------------------------------------------- |
| workspace                   | مساحة العمل          | relluma "Workspace"=organization. Never منظمة/مؤسسة                        |
| agent                       | وكيل                 | never بوت in product; SEO pages may say "بوت/شات بوت"                      |
| knowledge                   | المعرفة              | relluma term; collection of sources                                        |
| source                      | مصدر                 | wasil "knowledge source" = مصدر معرفة; file / link / text / Q&A            |
| Q&A pair                    | سؤال وجواب           |                                                                            |
| playground                  | ساحة التجربة         |                                                                            |
| release / publish           | إصدار / نشر          | relluma "Release" (frozen version); button "انشر"                          |
| conversation                | محادثة               | never دردشة                                                                |
| inbox                       | صندوق الوارد         | shared team inbox                                                          |
| handoff / escalation        | تسليم لموظف          | wasil "handoff" + relluma "Escalation": user-facing "تسليم"; internal both |
| take over / give back       | تولّي / إعادة للوكيل |                                                                            |
| lead                        | عميل محتمل           |                                                                            |
| appointment                 | موعد                 | request = طلب موعد                                                         |
| contact                     | جهة اتصال            | relluma Contact; for customers use "عميل" in sentences                     |
| channel                     | قناة                 | website widget = ويدجت الموقع                                              |
| widget                      | ويدجت                |                                                                            |
| action (tool)               | إجراء                | relluma Action                                                             |
| insight                     | رؤية / ملاحظة        | prefer "ملاحظة" in UI; "رؤى" only in analytics headings                    |
| citation                    | المصدر / اقتباس      | show as "المصدر"; mono ids                                                 |
| plan / quota                | الخطة / الحد         |                                                                            |
| member / teammate           | عضو / زميل           |                                                                            |
| template message (WhatsApp) | قالب رسالة           |                                                                            |
| business                    | النشاط التجاري       | never شركة                                                                 |
| audit log                   | سجل التدقيق          |                                                                            |

### 3.5 Emails (rules and set)

Rules: subject = action + brand ("أكّد بريدك في واصل"), one primary button, plain-text twin, support address in footer, no emoji, RTL `dir` and AR first for AR users, brand logo header. Set needed: verify, reset, invite, welcome (day 0, "اربط أول مصدر"), trial day 10 and day 14, quota 80% and 100%, handoff waiting (to team), payment receipt/failed, invoice ready (ZATCA), data export ready, security alert (new login, 2FA change). Existing 4 templates in `wasil/src/lib/server/email.ts` port with the footer fix.

---

## 4. SEO

### 4.1 Site structure (per locale `/ar/...` primary, `/en/...`)

`/` · `/pricing` · `/features/{whatsapp-chatbot, website-widget, shared-inbox, lead-capture, appointments, arabic-ai}` · `/solutions/{ecommerce, real-estate, clinics, salons, professional-services}` · `/compare/{chatbase, botpress, tidio, intercom-fin}` (+ `/alternatives/chatbase`) · `/security` · `/trust/subprocessors` · `/legal/{privacy, terms, refund, cookies, dpa}` · `/blog` · `/docs` (help articles) · `/changelog` · `/contact` · `/demo`. Existing relluma routes cover only home, pricing, contact, blog, legal.

### 4.2 Keyword clusters (verify volumes in Ahrefs/Keyword Planner; none measured here, unverified)

| Cluster                                                                                                | Arabic                                                                                  | English                                                                                  |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| WhatsApp bot KSA                                                                                       | شات بوت واتساب السعودية، بوت واتساب للمتاجر، رد آلي واتساب للأعمال، واتساب API السعودية | WhatsApp chatbot Saudi Arabia, WhatsApp AI agent for business, WhatsApp Business API KSA |
| Chatbase alternative                                                                                   | بديل Chatbase، أفضل بديل شات بيس بالعربي                                                | Chatbase alternative, Chatbase vs Wasil, Chatbase Arabic                                 |
| AI customer service Arabic                                                                             | خدمة عملاء بالذكاء الاصطناعي بالعربي، موظف خدمة عملاء آلي، شات بوت عربي للموقع          | Arabic AI customer service, Arabic chatbot for website                                   |
| Train on your data                                                                                     | شات بوت يتعلم من ملفاتك، بوت من موقعك                                                   | ChatGPT for your website, train chatbot on PDF/website                                   |
| Leads/appointments                                                                                     | شات بوت لجمع العملاء المحتملين، حجز مواعيد تلقائي واتساب                                | chatbot lead capture, appointment booking chatbot                                        |
| Vertical                                                                                               | شات بوت للمتاجر الإلكترونية، للعيادات، للعقارات                                         | chatbot for Shopify/real estate/clinics                                                  |
| Compliance                                                                                             | شات بوت متوافق مع نظام حماية البيانات الشخصية                                           | PDPL compliant chatbot (only after legal sign-off)                                       |
| Intent: Arabic users type "بوت/شات بوت", so titles use those words even though product term is "وكيل". |

### 4.3 Comparison pages

`/compare/chatbase` structure: summary table, who each is for, pricing (SAR vs USD, dated), Arabic quality test results (own data), WhatsApp and inbox, data location, migration steps ("استورد مصادرك"). Rules: fair, dated, sourced, no unsourced negatives; legal review for naming competitors (owner: human). Competitor facts must be fetched fresh (unverified now).

### 4.4 Technical gaps

- hreflang/alternates per page + x-default; `<html lang dir>` per route; canonical per locale (wasil: `canonical:"/"`, MKT-01).
- Sitemap: add all pages, `lastModified`, alternates (relluma has alternates but wrong locales; wasil lacks).
- robots: keep `/chat/`, `/api/`, `/dashboard` disallowed; add `noindex` on app routes; decide AI-crawler policy (allow for GEO visibility).
- JSON-LD: Organization (add `sameAs`, `contactPoint`), WebSite, SoftwareApplication with Offers in SAR (wasil `seo.ts` is good; add `availability`, aggregate none), FAQPage on /pricing and FAQ, BreadcrumbList, Article for blog. Pin to visible content (existing test `tests/unit/seo-jsonld.test.ts`).
- OG: per-locale and per-page dynamic OG image (`opengraph-image.tsx`), Arabic font embedded; wasil has one static `public/og.png`.
- Titles: AR title ≤ 55 chars, include keyword ("شات بوت واتساب"). Current `metaTitle` "واصل AI | موظف ذكي يخدم عملاءك 24/7" has no search term.
- Fonts: IBM Plex Sans Arabic / Cairo with `font-display:swap`; LCP check on mobile 4G.
- Core Web Vitals on landing (hero console is heavy; defer).

### 4.5 Blog and docs plan (relluma `packages/cms`: collections `blog`, `legal`, per-locale folders with `en.mdx`/`es.mdx`)

- Add `ar.mdx` per post and a `docs` collection (help articles from wasil help-content map, each traced to a real question). Add `tags`, `faq` frontmatter.
- First 12 posts (AR first): how to connect WhatsApp Business API in KSA; PDPL checklist for chatbots (legal-reviewed); Chatbase vs Wasil; train an agent on your website; reduce support load for stores; Arabic chatbot dialect testing; WhatsApp 24-hour window explained; lead capture setup; appointment booking; ZATCA invoice basics for SaaS buyers; handoff best practices; pricing in SAR explained.
- Remove the two sample template posts before launch (published with `publishedAt: 2026-04-19`).

---

## 5. Trust and legal (Saudi launch)

| Page / asset                                                                                                                                       | Needed before launch        | Exists?                                                    | Owner                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------- | --------------------------------------- |
| Privacy policy (PDPL: controller identity, purposes, legal bases, retention, rights, transfers outside KSA, contact/DPO, complaint route to SDAIA) | P0                          | Draft paragraph (wasil), placeholder (relluma)             | human legal                             |
| Terms of service (acceptable use, AI accuracy disclaimer, liability, termination, governing law KSA)                                               | P0                          | Draft paragraph                                            | human legal                             |
| Refund and cancellation policy                                                                                                                     | P0 (Moyasar/consumer rules) | No (terms say "will be completed")                         | human                                   |
| Cookie policy and consent banner                                                                                                                   | P1                          | relluma placeholder MDX only                               | human + agent                           |
| Data Processing Agreement (customers are controllers; Wasil processor)                                                                             | P1                          | No                                                         | human legal                             |
| Sub-processors list (hosting, LLM provider, email, Moyasar, Meta, Sentry) with region                                                              | P0 for PDPL transfers       | No                                                         | human supplies facts, agent drafts page |
| Security page (verified controls only: role-based access, 2FA, audit log, tenant isolation, encryption in transit/at rest if true, backups)        | P1                          | No; relluma MK-05 open                                     | agent drafts, human approves            |
| Data residency statement                                                                                                                           | P0 objection                | No                                                         | human (infra decision)                  |
| ZATCA e-invoice info (VAT number on invoices, Phase-2 status; claim nothing until implemented)                                                     | P1                          | No; wasil ZATCA "not implemented" per MARKETING_HONESTY.md | human                                   |
| Company identity in footer (CR number, address, VAT number)                                                                                        | P0 in KSA                   | No                                                         | human                                   |
| Contact/support page and email                                                                                                                     | P0                          | relluma contact template                                   | agent                                   |
| Acceptable use / AI disclosure policy, WhatsApp opt-in guidance                                                                                    | P1                          | No                                                         | human                                   |
| Status page / uptime                                                                                                                               | P2                          | wasil `docs/archive/UPTIME.md`                             | agent                                   |
| DPA/security questionnaire PDF                                                                                                                     | P2                          | No                                                         | human                                   |

Rules: no "PDPL compliant", "ZATCA certified", "SOC 2", "ISO" badges or customer logos until evidence exists (relluma LANDING_PAGE §6 + MARKETING_HONESTY.md). Legal pages carry an "updated" date from the CMS, not hardcoded copy.
