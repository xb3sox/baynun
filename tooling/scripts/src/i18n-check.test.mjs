import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALLOWED,
  ALLOWED_CODE,
  check,
  checkReplies,
  checkAdminLabels,
  findBanned,
  flattenKeys,
  load,
  loadDrafts,
  loadOperations,
  loadReplies,
} from "./i18n-check.mjs";

const banned = (text, locale) => findBanned(text, locale).map((r) => r.banned);

await test("flattens nested keys and ignores plural suffixes", () => {
  assert.deepEqual(
    [
      ...flattenKeys({
        a: { b: "x", n_one: "1", n_other: "2" },
        c: "y",
        e: {},
      }).keys(),
    ],
    ["a.b", "a.n", "c", "e"],
  );
});

await test("keys ending in a plural word without an _other sibling stay plain", () => {
  const { errors } = check({
    en: { c: { step_one: "1", step_two: "2" } },
    ar: { c: { step_one: "1" } },
  });
  assert.deepEqual(errors, ['c: "step_two" exists in en but not in ar']);
});

await test("a plain key next to its plural forms is checked on its own", () => {
  const forms = ["zero", "one", "two", "few", "many", "other"];
  const arPlural = Object.fromEntries(forms.map((f) => [`n_${f}`, "ن"]));
  const enBoth = { n: "N", n_one: "1", n_other: "n" };
  assert.deepEqual(check({ en: { c: enBoth }, ar: { c: arPlural } }).errors, [
    'c: "n" exists in en but not in ar',
  ]);
  const enReversed = { n_one: "1", n_other: "n", n: "N" };
  assert.deepEqual(
    check({ en: { c: enReversed }, ar: { c: { ...arPlural, n: "ن" } } }).errors,
    [],
  );
  assert.deepEqual(
    check({ en: { c: enReversed }, ar: { c: { n: "ن" } } }).errors,
    ['c: "n" in ar lacks plural form(s) zero, one, two, few, many, other'],
  );
});

await test("fails when a plural form is missing", () => {
  const { errors } = check({
    en: { c: { n_one: "1", n_other: "n" } },
    ar: { c: { n_zero: "", n_one: "", n_two: "", n_few: "", n_other: "" } },
  });
  assert.deepEqual(errors, ['c: "n" in ar lacks plural form(s) many']);
});

await test("fails when an empty section exists in one locale only", () => {
  const { errors } = check({ en: { c: { a: {} } }, ar: { c: {} } });
  assert.deepEqual(errors, ['c: "a" exists in en but not in ar']);
});

await test("fails when a key exists in one locale only", () => {
  const { errors } = check({
    en: { common: { a: "A", b: "B" } },
    ar: { common: { a: "أ", c: "ج" } },
  });
  assert.deepEqual(errors, [
    'common: "b" exists in en but not in ar',
    'common: "c" exists in ar but not in en',
  ]);
});

await test("fails when a namespace file exists in one locale only", () => {
  const { errors } = check({
    en: { common: {}, extra: {} },
    ar: { common: {} },
  });
  assert.deepEqual(errors, ["ar/extra.json is missing"]);
});

await test("accepts six Arabic plural forms against two English ones", () => {
  const forms = ["zero", "one", "two", "few", "many", "other"];
  const { errors } = check({
    en: { common: { n_one: "1", n_other: "n" } },
    ar: { common: Object.fromEntries(forms.map((f) => [`n_${f}`, "ن"])) },
  });
  assert.deepEqual(errors, []);
});

await test("flags banned glossary variants, with attached prefixes", () => {
  assert.deepEqual(banned("أنشئ منظمة جديدة"), ["منظمة"]);
  assert.deepEqual(banned("إعدادات المنظمة"), ["منظمة"]);
  assert.deepEqual(banned("اسم المؤسسة"), ["مؤسسة"]);
  assert.deepEqual(banned("شات بوت ذكي"), ["بوت"]);
  assert.deepEqual(banned("أضف الدردشة إلى موقعك"), ["دردشة"]);
  assert.deepEqual(banned("وشركتك"), ["شركة"]);
  assert.deepEqual(banned("وبالشركة"), ["شركة"]);
  assert.deepEqual(banned("فللمنظمة"), ["منظمة"]);
  assert.deepEqual(banned("وكمؤسسة"), ["مؤسسة"]);
  assert.deepEqual(banned("ابدأ بدون كود"), ["بدون كود"]);
  assert.deepEqual(banned("الذكاء متوقف الآن"), ["الذكاء"]);
});

await test("leaves canonical terms and look-alike words alone", () => {
  assert.deepEqual(banned("محادثة مع الوكيل في مساحة العمل"), []);
  assert.deepEqual(banned("روبوت"), []);
  assert.deepEqual(banned("بوتيرة سريعة"), []);
  assert.deepEqual(banned("الْمُنَظَّمَة"), ["منظمة"]);
  assert.deepEqual(banned("اشتراك مشتركة"), []);
  assert.deepEqual(banned("بدون برمجة"), []);
});

await test("flags the second word for a plan, a person, the widget and the agent", () => {
  assert.deepEqual(banned("رقِّ باقتك"), ["باقة"]);
  assert.deepEqual(banned("{{pct}}% من الحصة المستخدمة"), ["حصة"]);
  assert.deepEqual(banned("حُوّلت لموظف"), ["تحويل إلى موظف"]);
  assert.deepEqual(banned("معدل التحويل إلى موظف"), ["تحويل إلى موظف"]);
  assert.deepEqual(banned("تسليم لي"), ["تحويل إلى موظف"]);
  assert.deepEqual(banned("مُصعّدة"), ["تصعيد"]);
  assert.deepEqual(banned("بانتظار أحد الفريق"), ["بانتظار أحد الفريق"]);
  assert.deepEqual(banned("أضف نافذة المحادثة"), ["نافذة المحادثة"]);
  assert.deepEqual(banned("ودجت الموقع"), ["نافذة المحادثة"]);
  assert.deepEqual(banned("ما يتذكره المساعد"), ["المساعد"]);
  assert.deepEqual(banned("استئناف الذكاء"), ["الذكاء"]);
  assert.deepEqual(banned("موظف ذكي يخدم عملاءك"), ["موظف ذكي"]);
});

await test("an appointment request is never a bare new request", () => {
  assert.deepEqual(banned("طلب جديد"), ["طلب جديد"]);
  assert.deepEqual(banned("طلب موعد جديد"), []);
});

await test("flags dialect", () => {
  for (const text of [
    "ما فيه فواتير حتى الآن.",
    "الفاتورة غير موجودة أو ما عندك صلاحية لعرضها.",
    "وصلتنا بياناتك وبيتواصل معك فريقنا.",
    "وبيأكد لك الفريق الوقت.",
    "اختر الوكيل اللي يرد.",
    "انسخه الحين",
    "عشان يرد وكيلك",
    "كيف أقدر أخدمك؟",
    "خلّ الوكيل يرد.",
    "عبّ البيانات",
    "إذا حاب تكمل",
    "حاول مرة ثانية",
    "مافيه فواتير",
    "ماراح يرد الوكيل",
    "ليه توقف الوكيل؟",
    "وأضف هذا كمان",
    "بنرد عليك",
    "ما يحتاج موافقتك",
    "روح للإعدادات",
    "زي ما تريد",
  ])
    assert.deepEqual(banned(text), ["dialect"], text);
});

await test("leaves formal words that look like a banned one alone", () => {
  for (const text of [
    "تم التحويل",
    "التحويل إلى مباشر",
    "سجل التسليم",
    "انتهت نافذة واتساب البالغة 24 ساعة",
    "يحذف حسابك وكل ما فيه.",
    "لا يوجد ما يمكن اختياره بعد.",
    "نحتاج إلى مساعدة",
    "بانتظار موظف",
    "بانتظار أحد من الفريق",
    "طُلب موظف",
    "اكتب ما يحتاج إليه الوكيل.",
    "اختر ما يمكن مشاركته.",
    "إجازة ثاني أيام العيد",
    "روح الفريق",
    "شركة الشحن",
    "زي رسمي",
    "مساعد المدير",
    "العودة إليه",
  ])
    assert.deepEqual(banned(text), [], text);
});

await test("flags the banned English words", () => {
  assert.deepEqual(banned("Handed off to your team", "en"), ["handoff"]);
  assert.deepEqual(banned("Human escalation rate", "en"), ["handoff"]);
  assert.deepEqual(banned("Waiting for human", "en"), ["waiting for human"]);
  assert.deepEqual(banned("An AI employee", "en"), ["AI employee"]);
  assert.deepEqual(banned("Waiting for a teammate", "en"), []);
  assert.deepEqual(banned("{{handedOff}} conversations", "en"), []);
});

await test("a banned term is an error in either language", () => {
  const { errors } = check({
    en: { common: { a: "Handoff" } },
    ar: { common: { a: "دردشة" } },
  });
  assert.deepEqual(errors, [
    'en/common.json "a": uses "handoff" (Handoff), use "ask for a person"',
    'ar/common.json "a": uses "دردشة" (دردش), use "محادثة"',
  ]);
});

await test("a banned term in a reply written in code is an error", () => {
  assert.deepEqual(
    checkReplies({ "a.ts": 'const A = {\n  ar: "كيف أقدر أساعدك؟",\n};' }, []),
    ['a.ts:2: uses "dialect" (أقدر), use "formal Arabic (docs/BRAND.md §3)"'],
  );
});

await test("an exception for a code file covers only that file and word", () => {
  const allowlist = [
    { file: "a.ts", banned: "dialect", reason: "r" },
    { file: "c.ts", banned: "dialect", reason: "r" },
  ];
  const files = {
    "a.ts": '"الحين"; "باقة"',
    "b.ts": '"الحين"',
    "c.ts": '"الآن"',
  };
  assert.deepEqual(checkReplies(files, allowlist), [
    'a.ts:1: uses "باقة" (باقة), use "الخطة"',
    'b.ts:1: uses "dialect" (الحين), use "formal Arabic (docs/BRAND.md §3)"',
    "c.ts: remove the exception for dialect, it no longer matches",
  ]);
});

await test("reads every code file with Arabic, but not tests", () => {
  const paths = Object.keys(loadReplies());
  for (const path of [
    "apps/web/widget/src/i18n.ts",
    "apps/web/src/lib/consent-messages.ts",
    "packages/api/src/modules/voice/transfer.ts",
    "packages/api/src/modules/integrations/salla/order-reply.ts",
    "packages/email/src/templates/lifecycle/handoff-waiting.tsx",
  ])
    assert.ok(paths.includes(path), path);
  assert.deepEqual(
    paths.filter((path) => /\.(?:test|spec)\.|\/(?:test|e2e)\//.test(path)),
    [],
  );
});

await test("in the demo seed only the customer's lines may use dialect", () => {
  const seed = "packages/db/src/scripts/seed-demo.ts";
  const flagged = (text) =>
    checkReplies({ [seed]: text }, []).map((error) => error.split(": ")[0]);
  assert.deepEqual(
    flagged(
      [
        `{ from: "visitor", text: "ابغى موعد" },`,
        `{`,
        `  from: "visitor",`,
        `  text: "بدي أبدل العطر",`,
        `},`,
        `s: "شو عندكم عروض",`,
        `suggestedPrompts: [`,
        `  "أبغى أحجز موعد",`,
        `],`,
        `{ from: "agent", text: "تبغى أرشح لك؟" },`,
        `body: "أبشر، أرسل لي رقم الطلب",`,
      ].join("\n"),
    ),
    [`${seed}:10`, `${seed}:11`],
  );
});

await test("reads unpublished posts; بوت stays in their titles and H2", () => {
  assert.ok(
    Object.keys(loadDrafts()).includes(
      "packages/cms/src/collections/blog/content/chatbot-lead-capture/ar.mdx",
    ),
  );
  const post = "packages/cms/src/collections/blog/content/x/ar.mdx";
  assert.equal(
    checkReplies(
      {
        [post]: 'title: "شات بوت"\nkeyword: بوت\n## البوت\nاسأل البوت',
      },
      [],
    ).length,
    1,
  );
});

await test("OPERATIONS.md names the admin labels as they are now", () => {
  const trees = load();
  assert.deepEqual(checkAdminLabels(loadOperations(), trees), []);
  trees.en.admin.health.signals.quota = "Renamed";
  assert.equal(checkAdminLabels(loadOperations(), trees).length, 1);
});

await test("tanwin sits on the letter before the alef", () => {
  assert.deepEqual(banned("شكراً"), ["اً"]);
  assert.deepEqual(banned("شكرًا"), []);
});

await test("an allowlisted glossary exception skips only that key and term", () => {
  const allowlist = [
    { file: "ar/c.json", key: "a", banned: "شركة", reason: "r" },
    { file: "ar/c.json", key: "d", banned: "شركة", reason: "r" },
  ];
  const { errors } = check(
    {
      en: { c: { a: "A", b: "B", d: "D" } },
      ar: { c: { a: "الشركة", b: "الشركة", d: "الشركة والدردشة" } },
    },
    allowlist,
  );
  assert.deepEqual(errors, [
    'ar/c.json "b": uses "شركة" (الشركة), use "النشاط التجاري"',
    'ar/c.json "d": uses "دردشة" (والدردش), use "محادثة"',
  ]);
});

await test("a stale glossary allowlist entry is a warning", () => {
  const allowlist = [
    { file: "ar/c.json", key: "a", banned: "شركة", reason: "r" },
  ];
  const { errors, warnings } = check(
    { en: { c: { a: "A" } }, ar: { c: { a: "النشاط التجاري" } } },
    allowlist,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, [
    'stale glossary allowlist entry (no longer matches): ar/c.json "a" شركة',
  ]);
});

await test("every glossary allowlist entry gives a reason", () => {
  assert.ok(ALLOWED.length > 0);
  for (const entry of ALLOWED) assert.ok(entry.reason.trim(), entry.key);
  for (const entry of ALLOWED_CODE) assert.ok(entry.reason.trim(), entry.file);
});

await test("the repo translations are in parity and use one word per feature", () => {
  assert.deepEqual(check(load()).errors, []);
});

await test("the replies written in code use one word per feature", () => {
  assert.deepEqual(checkReplies({ ...loadReplies(), ...loadDrafts() }), []);
});
