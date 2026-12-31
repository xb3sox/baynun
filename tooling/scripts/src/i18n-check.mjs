// i18n check (issue #110): keeps the AR/EN JSON translations in lockstep and
// enforces one term per concept (docs/BRAND.md §6 Glossary).
// - Fails when a namespace file or a key exists in one locale only.
//   Plural keys (`<base>_<form>` with a `<base>_other` sibling) compare by base;
//   each locale must carry its CLDR forms (en: one/other, ar: all six).
// - Fails when a value uses a banned variant of a glossary term, or Saudi dialect
//   (the product speaks formal Arabic, docs/BRAND.md §3), unless that key and term
//   are in ALLOWED. A stale ALLOWED entry only warns.
// - Does the same for every code file that holds Arabic, except tests, unless
//   that file and term are in ALLOWED_CODE. Unpublished blog posts too.
// - Fails when docs/OPERATIONS.md no longer names an admin label as it is.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const TRANSLATIONS = "packages/i18n/src/translations";
const LOCALES = ["en", "ar"];
const BLOG = "packages/cms/src/collections/blog/content";
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

// Start of an Arabic word, allowing stacked proclitics: conjunction و/ف, then
// preposition ب/ل/ك, then article ال (or لل), e.g. وبالشركة.
const AR_START = String.raw`(?<![ء-ي])[وف]?[بلك]?(?:ال|لل)?`;
const ar = (stem) => new RegExp(`${AR_START}${stem}`, "u");

/** Banned variants from docs/BRAND.md §6. `use` is the canonical term. */
export const BANNED = [
  { pattern: ar("منظم[ةت]"), banned: "منظمة", use: "مساحة العمل" },
  { pattern: ar("مؤسس[ةت]"), banned: "مؤسسة", use: "مساحة العمل" },
  { pattern: ar("منش(?:أ[ةت]|آت)"), banned: "منشأة", use: "النشاط التجاري" },
  {
    pattern: ar("بوت(?:ات)?(?:ك|كم|نا|ه|ها)?(?![ء-ي])"),
    banned: "بوت",
    use: "وكيل",
  },
  { pattern: ar("دردش"), banned: "دردشة", use: "محادثة" },
  {
    // A courier or an insurer is a company, not the customer's business.
    pattern: ar("شرك[ةت](?! (?:ال)?(?:شحن|توصيل|نقل|تأمين|اتصالات)(?![ء-ي]))"),
    banned: "شركة",
    use: "النشاط التجاري",
  },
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
  {
    // "مساعد المدير" is a person's job.
    pattern: ar(
      "مساعد(?:ك)?(?![ء-ي])(?! (?:ال)?(?:مدير|رئيس|طبيب|إداري)(?![ء-ي]))",
    ),
    banned: "المساعد",
    use: "الوكيل",
  },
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
  "عشان|علشان|اللي|الحين|للحين|دحين|هذي|لهذي|هذول|كذا|لسا|لسه|شوي|شوية|بس|خل|عب|حاب|حابين|ليه|كمان",
  "وش|ايش|إيش|ليش|شلون|وين|لازم|مو|مب|يبغى|تبغى|أبغى|أبي|يبي|تبي|تبيه|ودك",
  "[أتين]قدر(?:ون)?|[تيب]+شوف(?:ه|ون)?|[تي]شتغل|[تي]سوي|[تي]صير|تروح|روح (?:إلى|لل[ء-ي]+)|يمشي",
  "توصلك|توصلهم|يوصلك|جاية|فاضي|حقه|حياك|أبشر|كمل|جاوب|لين|غلط",
  // Not "زي رسمي" (a uniform) or "ثاني أيام العيد" (a date).
  "زي(?! (?:ال)?(?:رسمي|موحد|مدرسي|عمل))",
  "(?:مرة|واحد|شيء|شي|وكيل|رقم|حساب|وقت|يوم|موظف|مكان) ثاني[ةه]?(?! أيام)",
  "بن(?:رد|تواصل|وصل|أكد)|ب[يت](?:وصل|تواصل|أكد|رد|نرسل)|[تي]ن(?:ربط|حذف|رسل|عاد|فحص|حسب)|ان(?:ربط|حذف)ت",
  // "كل ما فيه" and "ما يحتاج إليه" are formal: there ما means "what". So is
  // "ما يمكن مشاركته", which reads the same as the dialect "cannot": not listed.
  "(?<!(?:كل|يوجد) )ما ?(?:فيه|عندك|عندنا|عاد|عادت|راح|قدرنا|لقينا|لقى|وصل|وصلتهم|توصل|تنفحص|جاها|رجع|نعرض|بدأ|تحددت|يعرف|يحتاج(?! إلي)|تحفظ|يشبه|يستقبل)",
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

/** Tanwin goes on the letter before the alef: شكرًا. */
const TANWIN = { pattern: /[ء-ي]*اً/u, banned: "اً", use: "ًا" };

/** Where product code lives. Tests and seeds of test data are not our voice. */
const CODE_ROOTS = ["apps", "packages"];
const CODE_FILE = /(?<!\.(?:test|spec|d))\.(?:[cm]?js|jsx|tsx?)$/;
/** Dependencies, build output and tests; folders starting with a dot too. */
const SKIPPED_FOLDER =
  /^(?:\..*|node_modules|dist|build|out|coverage|public|e2e|test|tests|__.*)$/;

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
  ...Object.entries(CUSTOMER_WORDS).flatMap(([file, keys]) =>
    keys.map((key) => ({
      file,
      key,
      banned: "dialect",
      reason: "What a customer types in a sample chat",
    })),
  ),
];

const CUSTOMER_INPUT = "Matches what customers write; never shown";

/** Exceptions in code: one word group in one file. `reason` is one line. */
export const ALLOWED_CODE = [
  {
    file: "apps/web/src/modules/agents/evals/lib/evals-api.ts",
    banned: "dialect",
    reason: "Customers' messages in the ready-made test scenarios",
  },
  {
    file: "apps/web/src/modules/agents/lib/season-pack.ts",
    banned: "باقة",
    reason: "The old stored name, so the pack is not offered twice",
  },
  {
    file: "packages/api/src/modules/agents/defaults.ts",
    banned: "المساعد",
    reason: "The old stored prompts, to recognise an unedited agent",
  },
  ...["شركة", "مؤسسة"].map((banned) => ({
    file: "packages/db/src/scripts/seed-demo.ts",
    banned,
    reason: "A lead's employer and a courier, not the customer's business",
  })),
  {
    file: "packages/api/src/modules/evaluations/golden-arabic.ts",
    banned: "اً",
    reason: "A test tenant's refusal phrase, the same as in the golden sets",
  },
  ...Object.entries({
    "clarify.ts": ["dialect"],
    "directives.ts": ["dialect", "اً"],
    "injection-guard.ts": ["dialect", "بوت", "المساعد"],
    "latest-turn-injection.ts": ["dialect"],
    "query-rewrite.ts": ["dialect", "باقة", "اً"],
    "refusal-guard.ts": ["dialect", "اً"],
  }).flatMap(([file, terms]) =>
    terms.map((banned) => ({
      file: `packages/api/src/modules/chat/${file}`,
      banned,
      reason: CUSTOMER_INPUT,
    })),
  ),
];

/**
 * Text that keeps its own words, blanked before a file is checked: what a
 * customer types in the demo seed (BRAND.md §3), and بوت in a post's title,
 * keyword and H2 (BRAND.md §6).
 */
const NOT_OUR_VOICE = [
  {
    file: /\/seed-demo\.ts$/,
    patterns: [
      /from: "visitor",\s*text: "[^"\n]*"/g,
      /\bs: "[^"\n]*"/g,
      /suggestedPrompts: \[[^\]]*\]/g,
      /comment: [^\n]*/g,
    ],
  },
  {
    file: /\.mdx$/,
    patterns: [/(?<=^(?:title:|keyword:|## ).*)(?:شات )?(?:ال)?بوت/gm],
  },
];

const ourVoice = (path, text) =>
  NOT_OUR_VOICE.filter(({ file }) => file.test(path))
    .flatMap(({ patterns }) => patterns)
    .reduce(
      (rest, pattern) =>
        rest.replace(pattern, (found) => found.replace(/[^\n]/g, " ")),
      text,
    );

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

const match = (rule, value) => {
  const found = rule.pattern.exec(value)?.[0].trim();
  return found ? [{ ...rule, found }] : [];
};

/**
 * Banned variants used in a string (diacritics, tatweel and {{placeholders}}
 * ignored).
 */
export function findBanned(text, locale = "ar") {
  const plain = text.replace(/\{\{\w+\}\}|[\u0640\u064B-\u0652]/gu, "");
  const rules = locale === "ar" ? [...BANNED, ...DIALECT] : BANNED_EN;
  return [
    ...rules.flatMap((rule) => match(rule, plain)),
    ...(locale === "ar" ? match(TANWIN, text) : []),
  ];
}

const complaint = (where, { banned, found, use }) =>
  `${where}: uses "${banned}" (${found}), use "${use}"`;

/** Identifies one ALLOWED_CODE exception. */
const codeException = (path, banned) => `${path} ${banned}`;

/**
 * Banned variants in the Arabic lines of code files, given as `{ path: text }`,
 * and exceptions in `allowlist` that no longer match.
 */
export function checkReplies(files, allowlist = ALLOWED_CODE) {
  const allowed = new Set(
    allowlist.map((a) => codeException(a.file, a.banned)),
  );
  const used = new Set();
  const errors = Object.entries(files).flatMap(([path, text]) =>
    ourVoice(path, text)
      .split("\n")
      .flatMap((line, index) =>
        findBanned(line).flatMap((rule) => {
          const key = codeException(path, rule.banned);
          if (!allowed.has(key))
            return [complaint(`${path}:${index + 1}`, rule)];
          used.add(key);
          return [];
        }),
      ),
  );
  const stale = allowlist.filter(
    (a) => !used.has(codeException(a.file, a.banned)),
  );
  return [
    ...errors,
    ...stale.map(
      (a) =>
        `${a.file}: remove the exception for ${a.banned}, it no longer matches`,
    ),
  ];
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

/** Every product code file under a folder. */
const codeFiles = (folder) =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory())
      return SKIPPED_FOLDER.test(entry.name) ? [] : codeFiles(path);
    return CODE_FILE.test(entry.name) ? [path] : [];
  });

/** Reads every product code file that holds Arabic, as `{ path: text }`. */
export const loadReplies = (root = ROOT) =>
  Object.fromEntries(
    CODE_ROOTS.flatMap((folder) => codeFiles(join(root, folder)))
      .map((path) => [
        relative(root, path).replaceAll("\\", "/"),
        readFileSync(path, "utf8"),
      ])
      .filter(([, text]) => /[ء-ي]/u.test(text)),
  );

/** Blog posts that are not published yet, as `{ path: text }`. */
export const loadDrafts = (root = ROOT) =>
  Object.fromEntries(
    readdirSync(join(root, BLOG), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => `${BLOG}/${name}/ar.mdx`)
      .map((path) => [path, readFileSync(join(root, path), "utf8")])
      .filter(([, text]) => /^status: draft$/m.test(text)),
  );

export const loadOperations = (root = ROOT) =>
  readFileSync(join(root, "docs/OPERATIONS.md"), "utf8");

/** Admin labels the operations guide names, as `[key, how the guide writes it]`. */
const ADMIN_LABELS = [
  ["margins.header.title", (label) => `**${label}**`],
  ["health.header.title", (label) => `**${label}**`],
  ["waitlist.header.title", (label) => `Admin → ${label}`],
  ["waitlist.invite", (label) => `**${label}**`],
  ["organizations.header.title", (label) => `Admin → ${label}`],
  ["organizations.organization.founding.title", (label) => `**${label}**`],
  [
    "organizations.organization.founding.grant.action",
    (label) => `**${label}**`,
  ],
  [
    "organizations.organization.founding.withdraw.action",
    (label) => `**${label}**`,
  ],
  ...[
    "activation",
    "conversations",
    "handover",
    "quota",
    "ownerLogin",
    "payments",
  ].map((signal) => [`health.signals.${signal}`, (label) => `| ${label} (`]),
];

/** Admin labels that `guide` no longer writes as the English admin shows them. */
export function checkAdminLabels(guide, trees) {
  return ADMIN_LABELS.flatMap(([key, written]) => {
    const label = String(
      key.split(".").reduce((node, part) => node?.[part], trees.en.admin),
    );
    return guide.includes(written(label))
      ? []
      : [`docs/OPERATIONS.md: does not name admin.${String(key)} "${label}"`];
  });
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const trees = load();
  const { errors, warnings } = check(trees);
  errors.push(
    ...checkReplies({ ...loadReplies(), ...loadDrafts() }),
    ...checkAdminLabels(loadOperations(), trees),
  );
  for (const w of warnings) console.warn(`warning: ${w}`);
  for (const e of errors) console.error(`error: ${e}`);
  if (errors.length) {
    console.error(`i18n-check: ${errors.length} error(s)`);
    process.exit(1);
  }
  console.log(`i18n-check: ok (${warnings.length} glossary warning(s))`);
}
