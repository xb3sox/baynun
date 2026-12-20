// i18n check (issue #110): keeps the AR/EN JSON translations in lockstep and
// enforces one term per concept (docs/BRAND.md §6 Glossary).
// - Fails when a namespace file or a key exists in one locale only.
//   Plural keys (`<base>_<form>` with a `<base>_other` sibling) compare by base;
//   each locale must carry its CLDR forms (en: one/other, ar: all six).
// - Warns (never fails) when an Arabic value uses a banned variant of a glossary term,
//   unless that key and term are in ALLOWED (a stale ALLOWED entry warns too).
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
  { pattern: /الذكاء متوقف/u, banned: "الذكاء متوقف", use: "الرد الآلي متوقف" },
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

/** Banned glossary variants used in a string (diacritics and tatweel ignored). */
export function findBanned(text) {
  const plain = text.replace(/[ـً-ْ]/gu, "");
  return BANNED.filter((rule) => rule.pattern.test(plain));
}

/** Identifies one allowlisted (file, key, banned term) exception. */
const exception = (file, key, banned) => `${file} "${key}" ${banned}`;

/**
 * Compares locales given as `{ [locale]: { [namespace]: tree } }`.
 * Returns `errors` (missing files/keys) and `warnings` (banned terms in ar,
 * minus `allowlist` exceptions, plus stale exceptions).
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
    if (trees.ar?.[ns])
      for (const [key, value] of entries(trees.ar[ns]))
        for (const rule of findBanned(value)) {
          const id = exception(`ar/${ns}.json`, key, rule.banned);
          if (allowed.has(id)) used.add(id);
          else
            warnings.push(
              `ar/${ns}.json "${key}": uses "${rule.banned}", glossary term is "${rule.use}"`,
            );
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

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const { errors, warnings } = check(load());
  for (const w of warnings) console.warn(`warning: ${w}`);
  for (const e of errors) console.error(`error: ${e}`);
  if (errors.length) {
    console.error(`i18n-check: ${errors.length} error(s)`);
    process.exit(1);
  }
  console.log(`i18n-check: ok (${warnings.length} glossary warning(s))`);
}
