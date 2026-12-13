import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALLOWED,
  check,
  findBanned,
  flattenKeys,
  load,
} from "./i18n-check.mjs";

const banned = (text) => findBanned(text).map((r) => r.banned);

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
  assert.deepEqual(banned("الذكاء متوقف الآن"), ["الذكاء متوقف"]);
});

await test("leaves canonical terms and look-alike words alone", () => {
  assert.deepEqual(banned("محادثة مع الوكيل في مساحة العمل"), []);
  assert.deepEqual(banned("روبوت"), []);
  assert.deepEqual(banned("بوتيرة سريعة"), []);
  assert.deepEqual(banned("الْمُنَظَّمَة"), ["منظمة"]);
  assert.deepEqual(banned("اشتراك مشتركة"), []);
  assert.deepEqual(banned("بدون برمجة"), []);
});

await test("banned terms are warnings, not errors", () => {
  const { errors, warnings } = check({
    en: { common: { a: "chat" } },
    ar: { common: { a: "دردشة" } },
  });
  assert.deepEqual(errors, []);
  assert.equal(warnings.length, 1);
});

await test("an allowlisted glossary exception skips only that key and term", () => {
  const allowlist = [
    { file: "ar/c.json", key: "a", banned: "شركة", reason: "r" },
    { file: "ar/c.json", key: "d", banned: "شركة", reason: "r" },
  ];
  const { warnings } = check(
    {
      en: { c: { a: "A", b: "B", d: "D" } },
      ar: { c: { a: "الشركة", b: "الشركة", d: "الشركة والدردشة" } },
    },
    allowlist,
  );
  assert.deepEqual(warnings, [
    'ar/c.json "b": uses "شركة", glossary term is "النشاط التجاري"',
    'ar/c.json "d": uses "دردشة", glossary term is "محادثة"',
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
});

await test("the repo translations are in parity", () => {
  assert.deepEqual(check(load()).errors, []);
});
