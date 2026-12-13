import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue #76: the Data & privacy settings and the contact erase dialog. The
 * copy must name every retention window the API accepts, warn that a
 * shorter window deletes data, explain each error the privacy API returns,
 * and stay Arabic-only in Arabic.
 */

type Tree = { [key: string]: string | Tree };

const read = (locale: string, namespace: string): Tree =>
  JSON.parse(
    readFileSync(join(__dirname, locale, `${namespace}.json`), "utf8"),
  ) as Tree;

const at = (tree: Tree, path: string): Tree | string | undefined =>
  path
    .split(".")
    .reduce<Tree | string | undefined>(
      (node, key) => (node && typeof node !== "string" ? node[key] : undefined),
      tree,
    );

const strings = (tree: Tree | string | undefined): string[] =>
  tree === undefined
    ? []
    : typeof tree === "string"
      ? [tree]
      : Object.values(tree).flatMap(strings);

const SECTIONS = [
  ["organization", "privacy"],
  ["dashboard", "inbox.contact.erase"],
  ["common", "dataPrivacy"],
] as const;

/** Errors the privacy API can answer with (see `privacyErrorKey`). */
const ERROR_KEYS = [
  "forbidden",
  "twoFactorRequired",
  "rateLimited",
  "notFound",
  "confirmationMismatch",
  "storageFailed",
  "generic",
];

describe.each(["en", "ar"])("privacy copy (%s)", (locale) => {
  const organization = read(locale, "organization");
  const dashboard = read(locale, "dashboard");

  it("names keeping conversations and every retention window", () => {
    for (const option of ["off", "90", "180", "365"]) {
      expect(
        at(organization, `privacy.retention.options.${option}`),
      ).toBeTypeOf("string");
    }
  });

  it("warns that a shorter window deletes conversations", () => {
    for (const key of ["warningTitle", "warningBody", "confirmBody"]) {
      const text = at(organization, `privacy.retention.${key}`);
      expect(typeof text === "string" && text.trim()).toBeTruthy();
    }
  });

  it("explains every privacy API error, in settings and in the inbox", () => {
    for (const key of ERROR_KEYS) {
      expect(at(organization, `privacy.errors.${key}`)).toBeTypeOf("string");
      expect(at(dashboard, `inbox.contact.erase.errors.${key}`)).toBeTypeOf(
        "string",
      );
    }
  });
});

describe("privacy copy in Arabic", () => {
  it.each(SECTIONS)("%s:%s has no Latin letters", (namespace, path) => {
    const values = strings(at(read("ar", namespace), path));
    expect(values.length).toBeGreaterThan(0);
    // Interpolation placeholders ({{days}}) are code, not copy.
    const latin = values.filter((value) =>
      /[A-Za-z]/.test(value.replace(/\{\{\s*\w+\s*\}\}/g, "")),
    );
    expect(latin).toEqual([]);
  });

  it("calls a conversation محادثة, never دردشة", () => {
    const values = SECTIONS.flatMap(([namespace, path]) =>
      strings(at(read("ar", namespace), path)),
    );
    expect(values.filter((value) => value.includes("دردشة"))).toEqual([]);
  });
});
