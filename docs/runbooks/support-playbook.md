# Support playbook

Purpose: support replies, refunds and escalation. Last reviewed: 2026-12-15.

How the Baynun team answers workspace owners (#353): the reply target, the 20
questions owners ask most with ready Arabic and English replies (macros),
the refund rules (#141) and when to escalate to engineering.

Facts here come from the product as built. When the product changes, update
the macro and the matching help article in the same PR
(`packages/cms/src/collections/docs/content/`).

## 1. Basics

- **Where questions arrive:** the contact page (`/contact`) and the support
  address in `CONTACT_EMAIL` (shown in every email footer). The Baynun-run
  support inbox and its owner handoff are owner work (#353).
- **Reply target:** first reply within **4 hours** in KSA business hours, as
  published in the help center (`get-support`).
- **Language:** reply in the language the owner wrote in. Use the glossary
  in [`docs/BRAND.md`](../BRAND.md) §6 (وكيل، مساحة العمل، محادثة، صندوق
  الوارد) and no exclamation marks (§7.1).
- **Never ask for secrets.** No passwords, access tokens, app secrets or API
  keys. If an owner sends one, tell them to rotate it (macro 21).
- **Link the help article** in every reply that has one:
  `https://<domain>/<ar|en>/docs/<id>`.
- **Promise only what exists.** No dates for features, no prices before they
  are announced, no compliance wording (`apps/web/src/config/claims.ts`).
- **Outages:** when the cause is a confirmed outage, link the status page
  once it exists (go-live G23) instead of answering each ticket alone.

## 2. Top 20 owner questions

Each macro names its help article. Replace `<...>` before sending.

### 1. How do I create my first agent? (`create-agent`)

- **EN:** Open **Agents** and choose **New agent**. Setup has four steps:
  your business, knowledge, test and go live. Your agent answers only from
  what you give it. Guide: `<link>`
- **AR:** افتح **الوكلاء** واختر **وكيل جديد**. الإعداد أربع خطوات: نشاطك،
  والمعلومات، والتجربة، والنشر. يجيب وكيلك فقط مما تعطيه. الدليل: `<link>`

### 2. The agent gave a wrong answer or said it doesn't know (`add-knowledge`)

- **EN:** Your agent answers only from your knowledge sources. Add the
  missing information as a new source on the agent's **Knowledge** page,
  then ask the same question in the test chat. If the answer was wrong,
  please send us the exact question your customer asked. Guide: `<link>`
- **AR:** يجيب وكيلك فقط من مصادر معرفتك. أضف المعلومة الناقصة كمصدر جديد في
  صفحة **المعرفة** للوكيل، ثم اسأله السؤال نفسه في التجربة. وإذا كانت
  الإجابة خاطئة، أرسل لنا نص السؤال الذي طرحه عميلك. الدليل: `<link>`

### 3. The chat button doesn't appear on my site (`embed-widget`)

- **EN:** The chat only appears for a published agent. Open the agent, use
  **Publish Release**, then check that the embed code from the **Deploy**
  page is on the page just before the closing `</body>` tag. The **Widget
  activity** card shows when a visitor last chatted. Guide: `<link>`
- **AR:** تظهر المحادثة فقط للوكيل المنشور. افتح الوكيل واستخدم **نشر
  الإصدار**، ثم تأكد أن كود التضمين من صفحة **النشر** موجود قبل وسم إغلاق
  `</body>` مباشرةً. تُظهر بطاقة **نشاط الويدجت** آخر مرة تحدّث فيها زائر.
  الدليل: `<link>`

### 4. How do I connect WhatsApp? (`connect-whatsapp`)

- **EN:** You need a Meta app and a verified business first. Then open
  **Settings → Channels**, choose **Connect WhatsApp**, enter the phone
  number id, access token and app secret from Meta, and pick the agent that
  answers. Only owners and admins can do this. Guide: `<link>`
- **AR:** تحتاج أولًا تطبيقًا في ميتا ونشاطًا تجاريًا موثقًا. ثم افتح
  **الإعدادات ← القنوات** واختر **ربط واتساب**، وأدخل معرّف رقم الهاتف ورمز
  الوصول وسر التطبيق من ميتا، واختر الوكيل الذي يرد. يستطيع ذلك المالكون
  والمشرفون فقط. الدليل: `<link>`

### 5. The agent stopped replying on WhatsApp

Check, in this order: the connection still shows its agent (**Settings →
Channels**); the agent is published; the month's limit is not reached
(macro 10); a teammate has not taken over the conversation. If all four
are fine, escalate as S2.

- **EN:** Thanks for reporting it. Please check that your number still shows
  an agent under **Settings → Channels**, and that the agent is published.
  If a teammate took over a conversation, the agent stays quiet in it until
  it is given back. If all of that looks right, send us the time of a
  message that got no reply and we will look into it.
- **AR:** شكرًا لإبلاغنا. تأكد أن رقمك ما زال يظهر معه وكيل في **الإعدادات ←
  القنوات**، وأن الوكيل منشور. إذا تولّى أحد زملائك محادثة، يبقى الوكيل
  صامتًا فيها حتى تُعاد إليه. وإذا كان كل ذلك سليمًا، أرسل لنا وقت رسالة لم
  يصلها رد وسنتابعها.

### 6. How do I reply to a customer myself?

- **EN:** Open the conversation in the **Inbox** and choose **Take over**.
  The agent stops replying in that conversation until you give it back.
  Conversations from every channel are in the same inbox.
- **AR:** افتح المحادثة في **صندوق الوارد** واختر **تولّي المحادثة**. يتوقف الوكيل عن
  الرد في هذه المحادثة حتى تعيدها إليه. محادثات كل القنوات في صندوق الوارد
  نفسه.

### 7. How do I connect my Salla store? (`salla-store`)

- **EN:** Open **Settings → Integrations** and choose **Connect Salla** on
  the Salla store card, then approve access in Salla. To add your products
  to an agent, choose the agent on the same card and select **Sync now**.
  Only the workspace owner can connect a store. Guide: `<link>`
- **AR:** افتح **الإعدادات ← التكاملات** واختر **ربط سلة** في بطاقة متجر
  سلة، ثم وافق على الصلاحيات في سلة. لإضافة منتجاتك إلى وكيل، اختر الوكيل
  في البطاقة نفسها ثم **زامِن الآن**. يستطيع ربط المتجر مالك مساحة العمل
  فقط. الدليل: `<link>`

### 8. Can the agent tell customers their order status? (`salla-store`)

- **EN:** Yes, once your Salla store is connected. The status comes from
  Salla, not from the AI. The order must match the customer's phone: on
  WhatsApp the number they write from, on your website the Saudi mobile
  they give. Guide: `<link>`
- **AR:** نعم، بعد ربط متجرك في سلة. الحالة تأتي من سلة وليس من الذكاء
  الاصطناعي. ويجب أن يطابق الطلب جوال العميل: على واتساب الرقم الذي يراسل
  منه، وعلى موقعك رقم الجوال السعودي الذي يذكره. الدليل: `<link>`

### 9. How do I add my team? (`invite-team`)

- **EN:** Open your workspace's **Members** page, choose **Invite member**,
  enter their email and pick a role: owner, admin or member. They join when
  they accept the email invitation. Guide: `<link>`
- **AR:** افتح صفحة **الأعضاء** في مساحة عملك، واختر **دعوة عضو**، وأدخل
  بريده واختر دوره: مالك أو مشرف أو عضو. ينضم عند قبول الدعوة التي تصله
  بالبريد. الدليل: `<link>`

### 10. Automatic replies stopped: monthly limit reached (`billing-and-plans`)

Check **Usage** first: at the conversation limit only new conversations
stop; without AI credits every automatic reply stops.

- **EN:** Your workspace reached this month's limit of conversations (or AI
  credits), so automatic replies are paused. They resume at the start of
  next month (UTC), or once you move to a higher plan. You can see your
  usage in **Settings → Billing**. You and your team can still reply from
  the inbox.
- **AR:** وصلت مساحة عملك إلى حد المحادثات (أو رصيد الذكاء الاصطناعي) لهذا
  الشهر، فتوقفت الردود الآلية. تعود في بداية الشهر القادم (بتوقيت UTC)، أو
  عند الانتقال إلى خطة أعلى. تجد استهلاكك في **الإعدادات ← الفوترة**.
  ويستطيع فريقك الرد من صندوق الوارد.

### 11. Where are my invoices? (`billing-and-plans`)

- **EN:** Open **Settings → Billing → Invoices**. Each confirmed payment has
  a tax invoice in SAR including VAT. Use **View and print** to save it as
  PDF. Owners and admins can see invoices. Guide: `<link>`
- **AR:** افتح **الإعدادات ← الفوترة ← الفواتير**. لكل دفعة مؤكدة فاتورة
  ضريبية بالريال تشمل ضريبة القيمة المضافة. استخدم **عرض وطباعة** لحفظها
  بصيغة PDF. يراها المالكون والمشرفون. الدليل: `<link>`

### 12. I want a refund

Follow section 3 before replying.

- **EN:** We have received your refund request. Please send the invoice
  number from **Settings → Billing → Invoices**, from the account owner's
  email. We will reply within 5 business days.
- **AR:** وصلنا طلب الاسترداد. فضلًا أرسل رقم الفاتورة من **الإعدادات ←
  الفوترة ← الفواتير** من بريد مالك الحساب. سنرد عليك خلال 5 أيام عمل.

### 13. What happens when my paid period ends or I stop paying?

- **EN:** Your plan stays active until the end of the period you paid for.
  After that, your workspace moves to the Free plan limits. Nothing is
  deleted: your agents, knowledge and conversations stay, and you can
  renew at any time.
- **AR:** تبقى خطتك فعّالة حتى نهاية الفترة التي دفعت عنها. بعدها تنتقل مساحة
  عملك إلى حدود الخطة المجانية. لا يُحذف شيء: يبقى وكلاؤك ومعرفتك
  ومحادثاتك، ويمكنك التجديد متى شئت.

### 14. Where is my data stored, and is it used to train AI? (`privacy-and-data`)

- **EN:** Your data is hosted in Ireland with Vercel and Supabase, not in
  Saudi Arabia. Messages are also sent to OpenAI in the United States. Our
  beta agreement (`/legal/beta-agreement`) lists the other providers. Under
  our agreement with OpenAI, our default AI provider, the questions and
  knowledge excerpts we send are not used to train its models. Guide:
  `<link>`
- **AR:** تُستضاف بياناتك في أيرلندا لدى Vercel وSupabase. وهي ليست داخل
  السعودية. وتُرسل الرسائل أيضًا إلى OpenAI في الولايات المتحدة. وتذكر اتفاقية
  النسخة التجريبية (`/legal/beta-agreement`) بقية المزودين. وبموجب اتفاقنا مع OpenAI، مزود الذكاء
  الاصطناعي الافتراضي، لا تُستخدم الأسئلة ومقتطفات المعرفة التي نرسلها
  لتدريب نماذجها. الدليل: `<link>`

### 15. A customer asked us to delete their data (`customer-data`)

- **EN:** Open one of the customer's conversations in the **Inbox** and
  choose **Erase contact** under the contact details. It deletes the
  contact with all of their conversations, messages, attachments, leads and
  appointment requests, and cannot be undone. Owners and admins can do
  this. Guide: `<link>`
- **AR:** افتح إحدى محادثات العميل في **صندوق الوارد** واختر **محو بيانات
  العميل** أسفل بياناته. يُحذف العميل مع كل محادثاته ورسائلها ومرفقاتها،
  والعملاء المحتملين وطلبات المواعيد المرتبطة به، ولا يمكن التراجع عن ذلك.
  يستطيع ذلك المالكون والمشرفون. الدليل: `<link>`

### 16. How do I get a copy of my data? (`customer-data`)

- **EN:** The workspace owner can open **Settings → Data & privacy** and
  choose **Download export** for one JSON file of the workspace data.
  Secrets are never in it, and uploaded files are listed but not included.
  To share one conversation, use **Export conversation** in the inbox.
  Guide: `<link>`
- **AR:** يستطيع مالك مساحة العمل فتح **الإعدادات ← البيانات والخصوصية**
  واختيار **تنزيل التصدير** ليحصل على ملف JSON واحد ببيانات مساحة العمل. لا
  يحتوي الملف على أي أسرار، والملفات المرفوعة مذكورة بتفاصيلها فقط. لمشاركة
  محادثة واحدة، استخدم **تصدير المحادثة** في صندوق الوارد. الدليل: `<link>`

### 17. How do I delete my workspace? (`customer-data`)

- **EN:** The workspace owner can delete it from the workspace settings. It
  erases all of its data and stored files and removes everyone's access;
  the audit log and billing and tax records are kept. This cannot be
  undone, so download an export first if you need one.
- **AR:** يستطيع مالك مساحة العمل حذفها من إعدادات مساحة العمل. يمحو ذلك كل
  بياناتها وملفاتها المحفوظة ويزيل وصول الجميع، ويبقى سجل التدقيق وسجلات
  الفوترة والضريبة. لا يمكن التراجع عن ذلك، فنزّل نسخة من بياناتك أولًا إن
  احتجتها.

### 18. A customer wants to stop our messages (`customer-data`)

- **EN:** When a customer sends STOP or إيقاف (and a few similar words),
  messages your business starts stop for them: WhatsApp templates on that
  number, and missions on Telegram, Messenger and Instagram. They can still
  write to you and get replies. They opt back in by sending START or ابدأ.
  Guide: `<link>`
- **AR:** عندما يرسل العميل «إيقاف» أو STOP (وكلمات قليلة مشابهة)، تتوقف
  الرسائل التي يبدؤها نشاطك التجاري إليه: قوالب رسائل واتساب من هذا الرقم،
  والمهام على تيليجرام وماسنجر وإنستغرام. ويستطيع مراسلتك والحصول على رد.
  ويعيد اشتراكه بإرسال «ابدأ» أو START. الدليل: `<link>`

### 19. I can't sign in

- **EN:** On the sign-in page, choose **Forgot password?** and enter your
  email; we send you a reset link. If you lost the device for two-factor
  authentication, choose **Use a recovery code** and enter one of the
  recovery codes you saved. Never send us your password.
- **AR:** في صفحة الدخول اختر **نسيت كلمة المرور؟** وأدخل بريدك، وسنرسل لك
  رابطًا لإعادة تعيينها. وإذا فقدت جهاز التحقق بخطوتين، اختر **استخدام رمز
  استرداد** وأدخل أحد رموز الاسترداد التي حفظتها. لا ترسل لنا كلمة المرور
  أبدًا.

### 20. Which language does the agent reply in? (`create-agent`)

- **EN:** The language you choose when you create the agent, Arabic or
  English. You can change it later.
- **AR:** اللغة التي تختارها عند إنشاء الوكيل، العربية أو الإنجليزية. ويمكنك
  تغييرها لاحقًا.

### 21. Extra: an owner sent a secret

- **EN:** Thanks. For your safety, please do not send passwords, tokens or
  app secrets by email. Please create a new one now (for WhatsApp, in your
  Meta app), update it in Baynun, and delete the old one.
- **AR:** شكرًا لك. حفاظًا على أمانك، لا ترسل كلمات المرور أو الرموز أو أسرار
  التطبيقات بالبريد. فضلًا أنشئ رمزًا جديدًا الآن (لواتساب من تطبيقك في
  ميتا)، وحدّثه في بَيْنُون، واحذف القديم.

## 3. Refund rules (#141)

The public refund policy
(`packages/cms/src/collections/legal/content/refund-policy/`) is a **draft
for legal review** (`status: draft`). Until it is published, the owner approves every
refund; the draft rules below are the default the owner applies.

**Who refunds:** the owner, in the Stripe dashboard (launch billing, #839; Moyasar after launch). Baynun has no refund
button. Ask for the invoice number, from the account owner's email.

**Refund on Stripe, in two steps:**

1. Refund the payment.
2. After a full refund that ends the plan, cancel the subscription in Stripe
   too. A refund alone may leave it running: it would charge the customer
   again at the next renewal. Skip this step for a partial refund, or when
   the customer keeps the plan.

**Draft policy (default):**

| Case                                                                                     | Decision                                   |
| ---------------------------------------------------------------------------------------- | ------------------------------------------ |
| First paid payment, asked within 7 days, under 20% of the plan's conversation quota used | Full refund                                |
| Charged twice, or the wrong amount                                                       | Refund the extra charge                    |
| Charged after the owner stopped the plan                                                 | Full refund of that charge                 |
| Baynun down more than 24 hours in a row through our fault                                | Pro-rated refund or credit (owner decides) |
| Renewal, partly used period, or downgrade difference                                     | No refund, unless the law requires it      |
| Repeated subscribe-and-refund, or a terms violation                                      | May refuse, unless the law requires it     |

Reply within 5 business days. The bank can take up to 14 days to show it.

**What Baynun does after a refund on Stripe** (from the `refund.*`
webhooks; `packages/billing/web/src/providers/stripe/refund-state.ts`):

- **Partial refund, or a payment of an older period:** recorded; the plan
  stays active.
- **Full refund of the current period's plan payment:** the plan ends at
  once, even if an earlier plan-change payment was kept. The workspace
  returns to the Free plan limits; nothing is deleted. The billing screen
  shows the period as refunded.
- **Subscription not cancelled yet:** its status shows Unpaid. A new checkout
  and deleting the workspace or account are refused until it is cancelled, in
  Stripe or by the customer with Cancel subscription on the billing page.
- **The customer pays again** (a renewal or a plan change): the plan comes
  back.
- **Founding-50 store:** its seat is freed only when every payment is fully
  refunded and the subscription is cancelled. Otherwise the seat stays used.
- **Refund cancelled or failed:** the plan comes back too. For a failed one,
  return the money another way, then cancel the subscription.
- **No credit note or top-up change:** neither exists on Stripe.

**What Baynun does after a refund on Moyasar** (from the `payment_refunded` and
`payment_voided` webhooks, or the reconciliation job if a webhook is missed;
`packages/billing/web/src/providers/moyasar/lifecycle.ts`):

- **Partial refund:** the plan stays active.
- **Full refund or void:** the period that payment paid for ends at once.
  The workspace returns to the Free plan limits; nothing is deleted. The
  billing screen shows the period as refunded. Older periods are not
  touched.
- **Top-up credits:** a refund or void that ends the purchase takes its
  credits back.
- **Credit note:** issued automatically against the invoice, with VAT,
  while invoicing is on (`docs/OPERATIONS.md` §3). It is not shown in the
  app yet: query `tax_credit_note`.
- **Double payment:** a second capture on the same invoice is recorded as
  `rejected` (`double_payment`) and changes nothing; refund it by hand.

## 4. Escalation by severity

Open a GitHub issue for S1 to S3 with the workspace id (never customer
personal data or secrets), the time, the channel, steps and what the owner
saw. Link it in the ticket. Security problems also get the `security` label
(process: [go-live](go-live.md#security-findings-process)).

| Severity | Examples                                                                                                                                                             | Who and how fast                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1**   | Baynun down for many workspaces; one workspace sees another's data; a suspected breach or leaked secret; wrong charges to many owners; data lost                     | Call on-call now ([go-live](go-live.md#status-page-and-on-call)), backup after 15 min. Status page update within 15 min, then every 30 min, AR and EN |
| **S2**   | A core flow broken for a workspace with no workaround: no replies on a channel, widget not loading, sign-in failing, a payment not settling, export or erase failing | Engineering the same business day; issue labelled `type:bug`                                                                                          |
| **S3**   | Broken with a workaround, wrong agent answers with the right sources, Salla or knowledge sync failing, UI or copy bugs                                               | Issue within 1 business day; planned on the board                                                                                                     |
| **S4**   | How-to questions, feature requests, feedback                                                                                                                         | Answer with a macro; feature requests become issues if new                                                                                            |

- **S1 opens an incident:** the on-call follows the [incident response
  runbook](incident-response.md) (status page messages in AR and EN, and
  the personal-data breach process).
- **Raise the severity** if it touches personal data, payments or more than
  one workspace.
- **Tell the owner** what happens next and when you will write again. Do
  not promise a fix date.
- **Close the loop:** when the issue is fixed, reply to the owner, and add
  or update a macro and help article if the question will come again.
