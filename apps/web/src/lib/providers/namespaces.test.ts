import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { config } from "@workspace/i18n";

import { hostedTranslations } from "./hosted-translations";
import { MARKETING_NAMESPACES, ROOT_NAMESPACES } from "./namespaces";

/**
 * Static guard for the per-segment translation split: walks the import graph
 * of a segment and collects every namespace its client code can read. A
 * namespace missing from what the segment ships would render raw keys.
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const UI_WEB = resolve(SRC, "../../../packages/ui/web/src");
const APP = join(SRC, "app", "[locale]");
const NS = config.namespaces.join("|");
const EXTENSIONS = [".tsx", ".ts", "/index.tsx", "/index.ts"];

const IMPORT_PATTERNS = [
  /^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s*["']([^"']+)["']/gm,
  /^\s*import\s*["']([^"']+)["']/gm,
  /import\(\s*["']([^"']+)["']\s*\)/g,
];
const USE_TRANSLATION = /useTranslation\(\s*([^)]*?)\s*\)/g;
const NS_OPTION = /\bns:\s*(\[[^\]]*\]|["'][^"']+["'])/g;
const PREFIXED_KEY = new RegExp(`["'\`](${NS}):[A-Za-z]`, "g");
// `t("ns:key")` in a server component resolves on the server.
const SERVER_PREFIXED_KEY = new RegExp(
  String.raw`(?<!\bt\(\s*)["'` + "`" + String.raw`](${NS}):[A-Za-z]`,
  "g",
);

/**
 * Namespaces a shared file reads only from an export the segment never
 * renders. `ui-web/input.tsx`: "auth" belongs to PasswordInput (sign-in forms).
 */
const UNRENDERED: Record<string, { namespace: string; via: string }> = {
  [join(UI_WEB, "components", "input.tsx")]: {
    namespace: "auth",
    via: "PasswordInput",
  },
};
const QUOTED = /["']([^"']+)["']/g;

const withExtension = (base: string) =>
  [base, ...EXTENSIONS.map((ext) => base + ext)].find(
    (path) => existsSync(path) && statSync(path).isFile(),
  );

const resolveImport = (from: string, specifier = "") => {
  if (specifier.startsWith("~/")) {
    return withExtension(join(SRC, specifier.slice(2)));
  }
  if (specifier.startsWith(".")) {
    return withExtension(resolve(dirname(from), specifier));
  }
  if (specifier === "@workspace/ui-web") {
    return withExtension(join(UI_WEB, "index"));
  }
  if (specifier.startsWith("@workspace/ui-web/")) {
    const rest = specifier.slice("@workspace/ui-web/".length);
    return rest.startsWith("hooks/") || rest.startsWith("components/")
      ? withExtension(join(UI_WEB, rest))
      : withExtension(join(UI_WEB, "components", rest));
  }
  // ui-web's own subpath imports (package.json "imports").
  if (specifier.startsWith("#") && from.startsWith(UI_WEB)) {
    return withExtension(join(UI_WEB, specifier.slice(1)));
  }
  return undefined;
};

/** Edges into code this walker must see; an unresolved one is a test bug. */
const mustResolve = (specifier = "") =>
  specifier.startsWith("~/") ||
  specifier.startsWith(".") ||
  specifier.startsWith("#") ||
  specifier.startsWith("@workspace/ui-web");

const quoted = (text = "") =>
  [...text.matchAll(QUOTED)].flatMap((m) => (m[1] ? [m[1]] : []));

/** Namespaces read by the client code reachable from `entries`. */
const collectNamespaces = (entries: string[]) => {
  const used = new Map<string, string>();
  const seen = new Set<string>();
  const queue = entries.map((file) => ({ file, isClient: false }));

  const use = (namespace: string | undefined, file: string) => {
    if (!namespace) return;
    if (UNRENDERED[file]?.namespace === namespace) return;
    if (!used.has(namespace)) used.set(namespace, file);
  };

  while (queue.length > 0) {
    const next = queue.pop();
    if (!next) break;
    const source = readFileSync(next.file, "utf8");
    const isClient = next.isClient || /^\s*["']use client["']/.test(source);
    const id = `${next.file}|${isClient}`;
    if (seen.has(id)) continue;
    seen.add(id);

    // Server components may hand "ns:key" strings to client components;
    // server-only helpers (no JSX) that translate them themselves cannot.
    const isServerHelper =
      !isClient &&
      next.file.endsWith(".ts") &&
      /from "(~\/lib\/i18n|@workspace\/i18n\/server)"/.test(source);
    const keys = isClient ? PREFIXED_KEY : SERVER_PREFIXED_KEY;
    if (!isServerHelper) {
      for (const match of source.matchAll(keys)) use(match[1], next.file);
    }

    if (isClient) {
      for (const match of source.matchAll(USE_TRANSLATION)) {
        const args = match[1] ?? "";
        if (!args) {
          use("<all: useTranslation() without a namespace>", next.file);
          continue;
        }
        const first = args.startsWith("[")
          ? args.slice(0, args.indexOf("]") + 1)
          : /^["'][^"']+["']/.exec(args)?.[0];
        if (!first) {
          use(`<dynamic: useTranslation(${args})>`, next.file);
          continue;
        }
        for (const namespace of quoted(first)) use(namespace, next.file);
      }
      for (const match of source.matchAll(NS_OPTION)) {
        for (const namespace of quoted(match[1])) use(namespace, next.file);
      }
    }

    for (const pattern of IMPORT_PATTERNS) {
      for (const match of source.matchAll(pattern)) {
        const target = resolveImport(next.file, match[1]);
        if (target) queue.push({ file: target, isClient });
        else if (
          mustResolve(match[1]) &&
          !/\.(css|svg|json)$/.test(match[1] ?? "")
        ) {
          throw new Error(`Unresolved import ${match[1]} in ${next.file}`);
        }
      }
    }
  }

  const files = new Set([...seen].map((id) => id.split("|")[0] ?? id));
  return { used, files };
};

const filesIn = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? filesIn(join(dir, entry.name))
      : /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
        ? [join(dir, entry.name)]
        : [],
  );

const missing = (used: Map<string, string>, shipped: readonly string[]) =>
  [...used].filter(([namespace]) => !shipped.includes(namespace));

/** Files that name an exempted export (imported, aliased or rendered). */
const exemptionBreakers = (files: Set<string>) =>
  Object.entries(UNRENDERED).flatMap(([exempt, { via }]) =>
    [...files].filter(
      (file) =>
        file !== exempt &&
        new RegExp(String.raw`\b${via}\b`).test(readFileSync(file, "utf8")),
    ),
  );

describe("translation namespaces shipped per segment", () => {
  it("root layout, error and not-found read only the root namespaces", () => {
    const { used, files } = collectNamespaces(
      ["layout.tsx", "error.tsx", "not-found.tsx"].map((file) =>
        join(APP, file),
      ),
    );

    expect(files.size).toBeGreaterThan(10);
    expect(exemptionBreakers(files)).toEqual([]);
    expect(missing(used, ROOT_NAMESPACES)).toEqual([]);
  });

  it("root and marketing payloads stay free of the app-only namespaces", () => {
    const providers = readFileSync(
      join(SRC, "lib/providers/providers.tsx"),
      "utf8",
    );

    expect(providers).toMatch(
      /loadLocaleResources\(\s*locale,\s*ROOT_NAMESPACES\s*\)/,
    );
    expect([...ROOT_NAMESPACES, ...MARKETING_NAMESPACES]).toEqual([
      "common",
      "marketing",
    ]);
  });

  it("keeps session-bound providers and app bundles out of public chat", () => {
    const layout = readFileSync(join(APP, "chat/layout.tsx"), "utf8");
    expect(layout).not.toMatch(
      /AppSegmentProviders|SessionProviders|APP_NAMESPACES/,
    );
  });

  it.each(config.locales)(
    "sends only visitor copy to public chat (%s)",
    async (locale) => {
      const resources = await hostedTranslations(locale);
      const labels = resources[locale]?.dashboard.agents;
      expect(JSON.stringify(resources).length).toBeLessThan(8000);
      expect(labels).not.toHaveProperty("deploy");
      for (const file of ["hosted-chat-view", "hosted-pre-chat-form"]) {
        const source = readFileSync(
          join(SRC, "modules/agents/components", file + ".tsx"),
          "utf8",
        );
        // Every dotted key, whatever its group: only `agents` is shipped.
        for (const match of source.matchAll(/\bt\(\s*["`'](\w+\.[\w.]+)/g)) {
          const path = match[1]?.replace(/\.$/, "");
          if (path) expect(resources[locale]?.dashboard).toHaveProperty(path);
        }
      }
    },
  );

  it("marketing pages read only the root and marketing namespaces", () => {
    // The pages an emailed link opens get the same texts as the website.
    const { used, files } = collectNamespaces(
      ["(marketing)", "(focused)"].flatMap((group) =>
        filesIn(join(APP, group)),
      ),
    );

    expect(files.size).toBeGreaterThan(20);
    expect(used.has("marketing")).toBe(true);
    expect(exemptionBreakers(files)).toEqual([]);
    expect(
      missing(used, [...ROOT_NAMESPACES, ...MARKETING_NAMESPACES]),
    ).toEqual([]);
  });

  it("the help center reads only the root namespaces in the browser", () => {
    const { used, files } = collectNamespaces(filesIn(join(APP, "help")));

    expect(files.size).toBeGreaterThan(10);
    expect(missing(used, ROOT_NAMESPACES)).toEqual([]);
  });
});
