/**
 * Migrates the legacy app dictionaries (19 flat TS dicts deep-merged by
 * `src/lib/i18n/index.tsx`) into i18next JSON namespaces (issue #52).
 *
 * Source: the legacy files in git history (`LEGACY_REF`, reachable through
 * tag `archive/legacy-v1`), read with `git show` so the repo keeps no copy of
 * the old app. Fetch the tag first if your clone lacks it.
 *
 * Steps (docs/archive/audit/02-port-map.md section F):
 * 1. Deep-merge the dicts in the legacy load order, so the `*fix` overlays win
 *    exactly as they did at runtime. `mission` is dropped, and so are
 *    `SUPERSEDED_SECTIONS` (already ported by hand).
 * 2. Send each root section to its namespace (`SECTION_NAMESPACE`, else the
 *    namespace of the dict that first defined it).
 * 3. Rewrite `{var}` placeholders to i18next `{{var}}`.
 * 4. Write each section at the root of its namespace file, or at its
 *    `RENAMED_SECTIONS` key. A landing key that already holds other content
 *    stops the run (exit 1) instead of overwriting or duplicating it.
 * 5. Re-read the written files and count legacy keys that did not land with
 *    their effective value. Exits 1 when any did.
 *
 * Run: `node packages/i18n/scripts/migrate-legacy-dicts.ts [--check]`
 * `--check` writes nothing and exits 1 when a namespace file is out of date.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Last legacy commit that touched `src/lib/i18n/dicts`. */
const LEGACY_REF = "7f99b9ea";
/** Tag that keeps `LEGACY_REF` reachable; main's history does not hold it. */
export const LEGACY_TAG = "archive/legacy-v1";

/**
 * Fails early, with the fetch command, when `LEGACY_REF` is not in the local
 * clone (e.g. a clone without tags). `git` runs a git command, returns stdout.
 */
export const assertLegacyRef = (
  git: (args: string[]) => string = (args) =>
    execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }),
): void => {
  try {
    git(["cat-file", "-t", `${LEGACY_REF}^{commit}`]);
  } catch {
    throw new Error(
      `Legacy commit ${LEGACY_REF} not found. Run: git fetch origin tag ${LEGACY_TAG} --no-tags`,
    );
  }
};
const LEGACY_DIR = "src/lib/i18n/dicts";
const LOCALES = ["ar", "en"] as const;
const TRANSLATIONS = join(
  dirname(fileURLToPath(import.meta.url)),
  "../src/translations",
);

/** Legacy load order (`DICT_SOURCES` in the old `index.tsx`); later wins. */
const DICT_ORDER = [
  "core",
  "marketing",
  "agents",
  "inbox",
  "ops",
  "crawler",
  "wactions",
  "sharepage",
  "exports",
  "shellfix",
  "settingsfix",
  "datafix",
  "inboxfix",
  "authfix",
  "platform",
  "chatfix",
  "mission",
  "uifix",
  "onboarding",
] as const;

type DictName = (typeof DICT_ORDER)[number];

const DROPPED_DICTS: ReadonlySet<DictName> = new Set<DictName>(["mission"]);

/**
 * Sections already ported by hand that must not come back. Reported, not
 * counted as dropped.
 */
const SUPERSEDED_SECTIONS: Record<string, string> = {
  // marketing.landing was rewritten against docs/MARKETING_HONESTY.md; the
  // legacy copy states claims the registry has off (apps/web claims.test).
  landing: "marketing:landing",
};

/**
 * Sections whose root key the target namespace already uses for other copy
 * (`common.status`, `common.plan`, `dashboard.integrations`).
 */
const RENAMED_SECTIONS: Record<string, string> = {
  status: "baynunStatus",
  plan: "baynunPlan",
  integrations: "baynunIntegrations",
};

/** Default namespace per dict (port-map section F). */
const DICT_NAMESPACE: Record<DictName, string | undefined> = {
  core: undefined, // split per section below
  marketing: "marketing",
  agents: "agents",
  inbox: "inbox",
  ops: undefined, // split per section below
  crawler: "agents",
  wactions: "agents",
  sharepage: "widget",
  exports: "dashboard",
  shellfix: "common",
  settingsfix: "organization",
  datafix: "agents",
  inboxfix: "inbox",
  authfix: "auth",
  platform: "admin",
  chatfix: "widget",
  mission: undefined,
  uifix: "common",
  onboarding: "dashboard",
};

/** Sections whose namespace differs from their owning dict's default. */
const SECTION_NAMESPACE: Record<string, string> = {
  // core -> common (app shell, shared UI)
  brand: "common",
  common: "common",
  status: "common",
  priority: "common",
  nav: "common",
  cmd: "common",
  a11y: "common",
  dt: "common",
  me: "common",
  org: "common",
  plan: "common",
  toast: "common",
  banner: "common",
  notif: "common",
  // core -> auth (sign-in, sign-up, account settings)
  auth: "auth",
  // core -> dashboard (console pages)
  pin: "inbox",
  usage: "dashboard",
  csat: "dashboard",
  topics: "dashboard",
  journey: "dashboard",
  integrations: "dashboard",
  widgetCfg: "widget",
  // ops -> dashboard (overview, analytics), organization, billing
  ov: "dashboard",
  an: "dashboard",
  bl: "billing",
  ch: "organization",
  st: "organization",
  // inbox -> inbox (business hours live in the inbox dict)
  biz: "inbox",
};

type Tree = { [key: string]: string | Tree };
type Dicts = Record<DictName, Record<(typeof LOCALES)[number], Tree>>;

export const isTree = (value: unknown): value is Tree =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Same semantics as the legacy `deepMerge`: objects merge, leaves replace. */
export const deepMerge = (target: Tree, source: Tree): Tree => {
  const out: Tree = { ...target };
  for (const [key, value] of Object.entries(source)) {
    const current = out[key];
    out[key] =
      isTree(value) && isTree(current) ? deepMerge(current, value) : value;
  }
  return out;
};

/**
 * Tokens the user types themselves (custom-action URL/body templates); the
 * legacy `t()` never had a value for them, so they stay literal text.
 */
export const LITERAL_TOKENS: ReadonlySet<string> = new Set(["query"]);

/** `{name}` -> `{{name}}`; leaves `{{name}}` and `LITERAL_TOKENS` alone. */
export const toI18next = (value: string): string =>
  value.replace(/(?<!\{)\{(\w+)\}(?!\})/g, (token, name: string) =>
    LITERAL_TOKENS.has(name) ? token : `{{${name}}}`,
  );

const mapTree = (tree: Tree, fn: (value: string) => string): Tree =>
  Object.fromEntries(
    Object.entries(tree).map(([key, value]) => [
      key,
      isTree(value) ? mapTree(value, fn) : fn(value),
    ]),
  );

export const flatten = (
  tree: Tree,
  prefix = "",
  out = new Map<string, string>(),
): Map<string, string> => {
  for (const [key, value] of Object.entries(tree)) {
    if (isTree(value)) flatten(value, `${prefix}${key}.`, out);
    else out.set(`${prefix}${key}`, value);
  }
  return out;
};

const isEqual = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const loadDicts = async (): Promise<Dicts> => {
  const dir = mkdtempSync(join(tmpdir(), "baynun-dicts-"));
  try {
    const entries = await Promise.all(
      DICT_ORDER.map(async (name) => {
        const source = execFileSync(
          "git",
          ["show", `${LEGACY_REF}:${LEGACY_DIR}/${name}.ts`],
          { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
        );
        const file = join(dir, `${name}.ts`);
        writeFileSync(file, source);
        const module = (await import(pathToFileURL(file).href)) as Record<
          string,
          unknown
        >;
        const dict = module[name];
        if (!isTree(dict) || !isTree(dict.ar) || !isTree(dict.en)) {
          throw new Error(`${name}: expected { ar, en } dictionaries`);
        }
        return [name, { ar: dict.ar, en: dict.en }] as const;
      }),
    );
    return Object.fromEntries(entries) as Dicts;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Section -> namespace, from the dict that first defines the section. */
const sectionNamespaces = (dicts: Dicts): Map<string, string> => {
  const owners = new Map<string, string>();
  for (const name of DICT_ORDER) {
    if (DROPPED_DICTS.has(name)) continue;
    for (const locale of LOCALES) {
      for (const section of Object.keys(dicts[name][locale])) {
        if (owners.has(section) || section in SUPERSEDED_SECTIONS) continue;
        const namespace = SECTION_NAMESPACE[section] ?? DICT_NAMESPACE[name];
        if (!namespace) {
          throw new Error(`No namespace for section "${section}" (${name})`);
        }
        owners.set(section, namespace);
      }
    }
  }
  return owners;
};

/** Root keys of mission that other dicts also define: dropping changes them. */
const missionOverrides = (dicts: Dicts): string[] =>
  LOCALES.flatMap((locale) => {
    const others = flatten(
      DICT_ORDER.filter((name) => !DROPPED_DICTS.has(name)).reduce<Tree>(
        (acc, name) => deepMerge(acc, dicts[name][locale]),
        {},
      ),
    );
    return [...flatten(dicts.mission[locale]).keys()]
      .filter((key) => others.has(key))
      .map((key) => `${locale}:${key}`);
  });

const readNamespace = (locale: string, namespace: string): Tree => {
  const file = join(TRANSLATIONS, locale, `${namespace}.json`);
  if (!existsSync(file)) return {};
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isTree(parsed)) throw new Error(`${file}: expected a JSON object`);
  return parsed;
};

const main = async () => {
  const isCheck = process.argv.includes("--check");
  assertLegacyRef();
  const dicts = await loadDicts();
  const owners = sectionNamespaces(dicts);

  const merged = Object.fromEntries(
    LOCALES.map((locale) => [
      locale,
      mapTree(
        DICT_ORDER.filter((name) => !DROPPED_DICTS.has(name)).reduce<Tree>(
          (acc, name) => deepMerge(acc, dicts[name][locale]),
          {},
        ),
        toI18next,
      ),
    ]),
  ) as Record<(typeof LOCALES)[number], Tree>;

  // One landing key per section, so ar and en always agree. Any other content
  // there (a new collision, or a hand edit after migrating) stops the run.
  const target = new Map<string, { namespace: string; key: string }>();
  for (const [section, namespace] of owners) {
    const key = RENAMED_SECTIONS[section] ?? section;
    const conflicts = LOCALES.filter((locale) => {
      const existing = readNamespace(locale, namespace)[key];
      return (
        existing !== undefined && !isEqual(existing, merged[locale][section])
      );
    });
    if (conflicts.length > 0) {
      throw new Error(
        `${conflicts.join("+")}/${namespace}.json "${key}" already holds other content; add "${section}" to RENAMED_SECTIONS or resolve by hand`,
      );
    }
    target.set(section, { namespace, key });
  }

  const stale: string[] = [];
  for (const locale of LOCALES) {
    const namespaces = new Set([...target.values()].map((t) => t.namespace));
    for (const namespace of namespaces) {
      const next: Tree = { ...readNamespace(locale, namespace) };
      for (const [section, t] of target) {
        const value = merged[locale][section];
        if (t.namespace !== namespace || value === undefined) continue;
        next[t.key] = value;
      }
      const file = join(TRANSLATIONS, locale, `${namespace}.json`);
      const text = `${JSON.stringify(next, null, 2)}\n`;
      const current = existsSync(file) ? readFileSync(file, "utf8") : "";
      if (current === text) continue;
      stale.push(`${locale}/${namespace}.json`);
      if (!isCheck) writeFileSync(file, text);
    }
  }

  // Verify against what is on disk now.
  const dropped: string[] = [];
  let migrated = 0;
  for (const locale of LOCALES) {
    for (const [section, t] of target) {
      const value = merged[locale][section];
      if (value === undefined) continue;
      const written = readNamespace(locale, t.namespace)[t.key];
      const expected = flatten({ [section]: value });
      const actual =
        written === undefined ? new Map() : flatten({ [section]: written });
      for (const [key, text] of expected) {
        migrated += 1;
        if (actual.get(key) !== text) dropped.push(`${locale}:${key}`);
      }
    }
  }

  const missionKeys = LOCALES.reduce(
    (sum, locale) => sum + flatten(dicts.mission[locale]).size,
    0,
  );
  const superseded = Object.entries(SUPERSEDED_SECTIONS).map(
    ([section, by]) =>
      `${section} (${LOCALES.reduce((sum, locale) => {
        const value = merged[locale][section];
        return sum + (isTree(value) ? flatten(value).size : 0);
      }, 0)} keys, superseded by ${by})`,
  );
  const renamed = [...target]
    .filter(([section, t]) => section !== t.key)
    .map(([section, t]) => `${section} -> ${t.namespace}:${t.key}`);

  console.log(`Migrated keys (ar+en): ${migrated}`);
  console.log(
    `Dropped keys: ${dropped.length} (mission excluded: ${missionKeys})`,
  );
  console.log(
    `Mission overrides of other dicts: ${missionOverrides(dicts).length}`,
  );
  console.log(`Superseded sections: ${superseded.join(", ") || "none"}`);
  console.log(`Renamed sections: ${renamed.join(", ") || "none"}`);
  console.log(
    isCheck
      ? `Out of date: ${stale.join(", ") || "none"}`
      : `Written: ${stale.join(", ") || "none (already up to date)"}`,
  );
  for (const key of dropped.slice(0, 20)) console.log(`  dropped ${key}`);

  if (dropped.length > 0 && !isCheck) process.exitCode = 1;
  if (isCheck && stale.length > 0) process.exitCode = 1;
};

const isEntryPoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) await main();
