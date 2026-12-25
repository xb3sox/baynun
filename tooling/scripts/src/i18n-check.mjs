// i18n check (issue #110): keeps the AR/EN JSON translations in lockstep and
// enforces one term per concept (docs/BRAND.md §6 Glossary).
// - Fails when a namespace file or a key exists in one locale only.
//   Plural keys (`<base>_<form>` with a `<base>_other` sibling) compare by base;
//   each locale must carry its CLDR forms (en: one/other, ar: all six).
// - Fails when a value uses a banned variant of a glossary term, or Saudi dialect
//   (the product speaks formal Arabic, docs/BRAND.md §3), unless that key and term
//   are in ALLOWED. A stale ALLOWED entry only warns.
// - Does the same for the fixed replies that live in code (REPLY_FILES).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const TRANSLATIONS = "packages/i18n/src/translations";
const LOCALES = ["en", "ar"];
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

// Start of an Arabic word, allowing stacked proclitics: conjunction و/ف, then
// preposition ب/ل/ك, then article ال (or لل), e.g. وبالشركة.
const AR_START = String.raw`(?<![ء-ي])[وف]?[بلك]?(?:ال|لل)?`;
const ar = (stem) => new RegExp(`${AR_START}${stem}`, "u");

/** Banned variants from docs/BRAND.md §6. `use` is the canonical term. */
export const BANNED = [
  { pattern: ar("منظم[ةت]"), banned: "منظمة", use: "مساحة العمل" },
  { pattern: ar("مؤسس[ةت]"), banned: "مؤسسة", use: "مساحة العمل" },
  {
    pattern: ar("بوت(?:ات)?(?:ك|كم|نا|ه|ها)?(?![ء-ي])"),
    banned: "بوت",
    use: "وكيل",
  },
  { pattern: ar("دردش"), banned: "دردشة", use: "محادثة" },
  { pattern: ar("شرك[ةت]"), banned: "شركة", use: "النشاط التجاري" },
  { pattern: /بدون كود/u, banned: "بدون كود", use: "بدون برمجة" },
  { pattern: /موظف ذكي/u, banned: "موظف ذكي", use: "وكيل" },
  {
    // A whole label. An order badge says the same words: see ALLOWED.
    pattern: /^طلب جديد$/u,
    banned: "طلب جديد",
    use: "طلب موعد جديد",
  },
  {
    pattern: /الذكاء متوقف|(?:استئناف|يديرها|ملخص) الذكاء(?! الاصطناعي)/u,
    banned: "الذكاء",
    use: "الردود الآلية / الوكيل",
  },
  { pattern: ar("باق[ةت]"), banned: "باقة", use: "الخطة" },
  { pattern: ar("حص[ةت](?:ك|كم)?(?![ء-ي])"), banned: "حصة", use: "الحد" },
  { pattern: ar("مساعد(?:ك)?(?![ء-ي])"), banned: "المساعد", use: "الوكيل" },
  {
    pattern: ar("ودجت|(?:نافذة|أداة|مربع) (?:ال)?محادثة"),
    banned: "نافذة المحادثة",
    use: "الويدجت",
  },
  {
    // A person joining a chat; a lead that "converted" or a currency is not this.
    pattern:
      /(?:تحويل|تحويلك|تحويلات|حول(?:ت|ها)?|يحول|[تي]تحول|محولة|تسليم)(?: محادثة| المحادثة)? (?:إلى |ل)(?:ال|أحد )?(?:ي(?![ء-ي])|موظف|فريق|لموظف|لفريق|شخص|دعم|عضاء|أعضاء)/u,
    banned: "تحويل إلى موظف",
    use: "طلب موظف",
  },
  { pattern: ar("(?:تصعيد|مصعد[ةه])"), banned: "تصعيد", use: "طلب موظف" },
  {
    pattern: /بانتظار (?:استلام )?أحد (?:أعضاء )?الفريق/u,
    banned: "بانتظار أحد الفريق",
    use: "بانتظار أحد من الفريق",
  },
];

/** A whole Arabic word, with an attached و or ف allowed. */
const word = (words) =>
  new RegExp(String.raw`(?<![ء-ي])[وف]?(?:${words})(?![ء-ي])`, "u");

const DIALECT_USE = "formal Arabic (docs/BRAND.md §3)";

/**
 * Saudi dialect. Only words formal Arabic does not use: a word that is also
 * formal (حق، فيه، وحدة) is listed inside the phrase that makes it dialect.
 */
export const DIALECT = [
  "عشان|علشان|اللي|الحين|للحين|دحين|هذي|لهذي|هذول|كذا|لسا|لسه|شوي|شوية|زي|بس",
  "وش|ايش|إيش|ليش|شلون|وين|لازم|مو|مب|يبغى|تبغى|أبغى|أبي|يبي|تبي|تبيه|ودك",
  "[أتين]قدر(?:ون)?|[تيب]+شوف(?:ه|ون)?|[تي]شتغل|[تي]سوي|[تي]صير|تروح|روح|يمشي",
  "توصلك|توصلهم|يوصلك|جاية|فاضي|حقه|حياك|أبشر|كمل|جاوب|لين|ثاني|غلط",
  "ب[يت](?:وصل|تواصل|أكد|رد|نرسل)|[تي]ن(?:ربط|حذف|رسل|عاد|فحص|حسب)|ان(?:ربط|حذف)ت",
  // "كل ما فيه" and "لا يوجد ما يمكن" are formal: there ما means "what".
  "(?<!(?:كل|يوجد) )ما (?:فيه|عندك|عندنا|عاد|عادت|راح|قدرنا|لقينا|لقى|وصل|وصلتهم|توصل|تنفحص|جاها|يمكن|رجع|نعرض|بدأ|تحددت|يعرف|يحتاج|تحفظ|يشبه|يستقبل)",
  "ما تم حجز|الخاص فيك|(?:مرة|صفحة|عمل) وحدة|راح [أتين][ء-ي]+",
].map((words) => ({
  pattern: word(words),
  banned: "dialect",
  use: DIALECT_USE,
}));

/** Banned English: BRAND.md §6 "ask for a person" and "waiting for a teammate". */
export const BANNED_EN = [
  {
    pattern: /\bhand(?:s|ed|ing)?[- ]?(?:off|over)s?\b|\bescalat/i,
    banned: "handoff",
    use: "ask for a person",
  },
  {
    pattern: /\bwaiting (?:for|on) (?:a )?human\b/i,
    banned: "waiting for human",
    use: "waiting for a teammate",
  },
  { pattern: /\bAI employee/i, banned: "AI employee", use: "AI agent" },
];

/** Code files whose Arabic strings customers hear or read as they are. */
export const REPLY_FILES = [
  "apps/web/widget/src/i18n.ts",
  "packages/api/src/modules/billing/zatca/line-text.ts",
  "packages/api/src/modules/channels/telegram/service.ts",
  "packages/api/src/modules/voice/campaigns.ts",
  "packages/api/src/modules/voice/recording.ts",
  "packages/api/src/modules/voice/service.ts",
  "packages/api/src/modules/voice/transfer.ts",
  "packages/shared/src/constants/agent-templates.ts",
];

/** What a customer types in a sample chat stays in dialect (BRAND.md §3). */
const CUSTOMER_WORDS = {
  "ar/agents.json": ["agents.pgSuggest3"],
  "ar/marketing.json": [
    "landing.booking.message.ask",
    "landing.inbox.rows.lama.text",
    "landing.inbox.rows.sara.text",
    "landing.picture.rows.appointment.message",
    "landing.picture.rows.waiting.message",
    "landing.steps.chat.person",
    "landing.steps.chat.reason",
  ],
  "ar/organization.json": ["ch.simTextPh"],
};

/** The Ramadan and Eid pack is a set of ready answers, not a plan. */
const CONTENT_PACK_KEYS = [
  "added",
  "adding",
  "description",
  "failed",
  "fieldRequired",
  "submit",
  "tooLong",
];

/**
 * Glossary exceptions: a banned word that names a different concept in this
 * one string. `file` is `ar/<namespace>.json`; `reason` is one line.
 */
export const ALLOWED = [
  {
    file: "ar/dashboard.json",
    key: "leads.fields.company",
    banned: "شركة",
    reason: "A lead's employer (a third party), not the customer's business",
  },
  {
    file: "ar/marketing.json",
    key: "landing.footer.company.label",
    banned: "شركة",
    reason:
      "Baynun's own registered company (CR, VAT), not the customer's business",
  },
  {
    file: "ar/dashboard.json",
    key: "channels.events.event.order_created.title",
    banned: "طلب جديد",
    reason: "A store order, not an appointment request",
  },
  ...CONTENT_PACK_KEYS.map((key) => ({
    file: "ar/dashboard.json",
    key: `agents.create.pack.${key}`,
    banned: "باقة",
    reason: "A pack of ready answers, not a plan",
  })),
  ...Object.entries(CUSTOMER_WORDS).flatMap(([file, keys]) =>
    keys.map((key) => ({
      file,
      key,
      banned: "dialect",
      reason: "What a customer types in a sample chat",
    })),
  ),
];

/**
 * @typedef {object} KeyEntry
 * @property {boolean} plain  the key itself exists (string leaf or empty object)
 * @property {Set<string>} forms  plural forms present as `<key>_<form>`
 */

/**
 * Flattens a translation tree into `dottedKey -> { plain, forms }`. A key is
 * plural only when its `<base>_other` sibling exists. A plain key and its
 * plural forms may coexist; both are tracked regardless of order.
 * @param {object} tree
 * @param {string} [prefix]
 * @param {Map<string, KeyEntry>} [out]
 * @returns {Map<string, KeyEntry>}
 */
export function flattenKeys(tree, prefix = "", out = new Map()) {
  const entry = (path) => {
    if (!out.has(path)) out.set(path, { plain: false, forms: new Set() });
    return out.get(path);
  };
  const children = Object.entries(tree);
  if (prefix && !children.length) entry(prefix.slice(0, -1)).plain = true;
  for (const [key, value] of children) {
    if (value && typeof value === "object") {
      flattenKeys(value, `${prefix}${key}.`, out);
      continue;
    }
    const form = PLURAL_SUFFIX.exec(key)?.[1];
    const base = key.replace(PLURAL_SUFFIX, "");
    if (!form || !(`${base}_other` in tree))
      entry(`${prefix}${key}`).plain = true;
    else entry(`${prefix}${base}`).forms.add(form);
  }
  return out;
}

/**
 * Plural forms a locale must provide (CLDR), e.g. en: one/other, ar: all six.
 * @param {string} locale
 * @returns {string[]}
 */
const CLDR_ORDER = ["zero", "one", "two", "few", "many", "other"];

// Sorted into CLDR order: `pluralCategories` order varies by ICU build.
const pluralForms = (locale) =>
  new Intl.PluralRules(locale)
    .resolvedOptions()
    .pluralCategories.toSorted(
      (a, b) => CLDR_ORDER.indexOf(a) - CLDR_ORDER.indexOf(b),
    );

/**
 * Walks every string leaf of a translation tree.
 * @yields {[string, string]} `[dottedKey, value]`
 */
function* entries(tree, prefix = "") {
  for (const [key, value] of Object.entries(tree)) {
    if (value && typeof value === "object")
      yield* entries(value, `${prefix}${key}.`);
    else if (typeof value === "string") yield [`${prefix}${key}`, value];
  }
}

/**
 * Banned variants used in a string (diacritics, tatweel and {{placeholders}}
 * ignored).
 */
export function findBanned(text, locale = "ar") {
  const plain = text.replace(/\{\{\w+\}\}|[\u0640\u064B-\u0652]/gu, "");
  const rules = locale === "ar" ? [...BANNED, ...DIALECT] : BANNED_EN;
  return rules.flatMap((rule) => {
    const found = rule.pattern.exec(plain)?.[0].trim();
    return found ? [{ ...rule, found }] : [];
  });
}

const complaint = (where, { banned, found, use }) =>
  `${where}: uses "${banned}" (${found}), use "${use}"`;

/** Banned variants in the Arabic lines of code files, given as `{ path: text }`. */
export function checkReplies(files) {
  return Object.entries(files).flatMap(([path, text]) =>
    text
      .split("\n")
      .flatMap((line, index) =>
        findBanned(line).map((rule) => complaint(`${path}:${index + 1}`, rule)),
      ),
  );
}

/** Identifies one allowlisted (file, key, banned term) exception. */
const exception = (file, key, banned) => `${file} "${key}" ${banned}`;

/**
 * Compares locales given as `{ [locale]: { [namespace]: tree } }`.
 * Returns `errors` (missing files/keys, and banned terms that `allowlist` does
 * not name) and `warnings` (stale exceptions).
 */
export function check(trees, allowlist = ALLOWED) {
  const errors = [];
  const warnings = [];
  const allowed = new Set(
    allowlist.map((a) => exception(a.file, a.key, a.banned)),
  );
  const used = new Set();
  const [base, ...others] = Object.keys(trees);
  const namespaces = new Set(
    Object.values(trees).flatMap((t) => Object.keys(t)),
  );

  for (const ns of [...namespaces].sort()) {
    for (const locale of Object.keys(trees))
      for (const [key, value] of entries(trees[locale][ns] ?? {}))
        for (const rule of findBanned(value, locale)) {
          const id = exception(`${locale}/${ns}.json`, key, rule.banned);
          if (allowed.has(id)) used.add(id);
          else errors.push(complaint(`${locale}/${ns}.json "${key}"`, rule));
        }

    const missingIn = Object.keys(trees).filter((l) => !(ns in trees[l]));
    for (const locale of missingIn)
      errors.push(`${locale}/${ns}.json is missing`);
    if (missingIn.length) continue;

    const keys = Object.fromEntries(
      Object.entries(trees).map(([l, t]) => [l, flattenKeys(t[ns])]),
    );
    // A key is missing when absent, or when `from` has the plain key but `to`
    // only has its plural forms.
    const lacks = (from, to) =>
      [...keys[from]]
        .filter(([key, { plain }]) => {
          const target = keys[to].get(key);
          return !target || (plain && !target.plain);
        })
        .map(([key]) => `${ns}: "${key}" exists in ${from} but not in ${to}`);
    for (const other of others)
      errors.push(...lacks(base, other), ...lacks(other, base));

    // A key that is plural in any locale must carry every CLDR form in each locale.
    const plural = new Set(
      Object.values(keys).flatMap((m) =>
        [...m].filter(([, { forms }]) => forms.size).map(([key]) => key),
      ),
    );
    for (const [locale, map] of Object.entries(keys)) {
      const required = pluralForms(locale);
      for (const key of plural) {
        const forms = map.get(key)?.forms;
        if (!forms) continue; // already reported as missing
        const missing = required.filter((f) => !forms.has(f));
        if (missing.length)
          errors.push(
            `${ns}: "${key}" in ${locale} lacks plural form(s) ${missing.join(", ")}`,
          );
      }
    }
  }
  // Only entries for a checked ar file can be stale.
  for (const a of allowlist) {
    const id = exception(a.file, a.key, a.banned);
    const ns = a.file.replace(/^ar\/|\.json$/g, "");
    if (trees.ar?.[ns] && !used.has(id))
      warnings.push(
        `stale glossary allowlist entry (no longer matches): ${id}`,
      );
  }
  return { errors, warnings };
}

/** Reads every `<locale>/<namespace>.json` under the translations folder. */
export function load(root = ROOT, locales = LOCALES) {
  const dir = join(root, TRANSLATIONS);
  return Object.fromEntries(
    locales.map((locale) => [
      locale,
      Object.fromEntries(
        readdirSync(join(dir, locale))
          .filter((file) => file.endsWith(".json"))
          .map((file) => [
            file.replace(/\.json$/, ""),
            JSON.parse(readFileSync(join(dir, locale, file), "utf8")),
          ]),
      ),
    ]),
  );
}

/** Reads the REPLY_FILES. */
export const loadReplies = (root = ROOT) =>
  Object.fromEntries(
    REPLY_FILES.map((path) => [path, readFileSync(join(root, path), "utf8")]),
  );

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const { errors, warnings } = check(load());
  errors.push(...checkReplies(loadReplies()));
  for (const w of warnings) console.warn(`warning: ${w}`);
  for (const e of errors) console.error(`error: ${e}`);
  if (errors.length) {
    console.error(`i18n-check: ${errors.length} error(s)`);
    process.exit(1);
  }
  console.log(`i18n-check: ok (${warnings.length} glossary warning(s))`);
}
