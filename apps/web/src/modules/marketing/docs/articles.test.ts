import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { claims } from "~/config/claims";

/** Help articles (#353): `packages/cms/src/collections/docs/content/<id>/<locale>.mdx`. */
const CONTENT = new URL(
  "../../../../../../packages/cms/src/collections/docs/content/",
  import.meta.url,
);
const LOCALES = ["ar", "en"] as const;

/** Arabic words the BRAND glossary (docs/BRAND.md §6) rules out. */
const BANNED_AR = /منظمة|مؤسسة|دردشة|بدون كود|(?:^|\P{L})بوت(?:\P{L}|$)/u;

interface Article {
  frontmatter: string;
  body: string;
}

const ids = readdirSync(CONTENT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

const read = (id: string, locale: string): Article => {
  // A Windows checkout can end its lines with \r\n.
  const raw = readFileSync(
    new URL(`${id}/${locale}.mdx`, CONTENT),
    "utf8",
  ).replaceAll("\r\n", "\n");
  const [, frontmatter = "", body = ""] =
    /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw) ?? [];
  return { frontmatter, body };
};

const field = (frontmatter: string, name: string): string | undefined =>
  new RegExp(`^${name}: (.+)$`, "m").exec(frontmatter)?.[1]?.trim();

const faqCount = (frontmatter: string): number =>
  frontmatter.match(/^ {2}- q: /gm)?.length ?? 0;

/** Site paths the article links to, in order of first use. */
const internalLinks = (body: string): string[] => [
  ...new Set(
    [...body.matchAll(/\]\((\/[^)\s]*)\)/g)].map(([, href = ""]) => href),
  ),
];

describe("help articles", () => {
  it("cover Salla and privacy, including customer data requests", () => {
    expect(ids).toEqual(
      expect.arrayContaining([
        "salla-store",
        "privacy-and-data",
        "customer-data",
      ]),
    );
  });

  describe.each(ids)("%s", (id) => {
    it("exists in Arabic and English", () => {
      for (const locale of LOCALES) {
        expect(existsSync(new URL(`${id}/${locale}.mdx`, CONTENT))).toBe(true);
      }
    });

    it("has the same category, order, status and FAQ count in both", () => {
      const [ar, en] = LOCALES.map((locale) => read(id, locale).frontmatter);
      for (const name of ["category", "order", "status"]) {
        expect(field(ar ?? "", name)).toBe(field(en ?? "", name));
      }
      expect(faqCount(ar ?? "")).toBe(faqCount(en ?? ""));
      expect(field(ar ?? "", "title")).toBeTruthy();
      expect(field(ar ?? "", "description")).toBeTruthy();
    });

    it("links the same pages in both, and only to articles that exist", () => {
      const [ar, en] = LOCALES.map((locale) =>
        internalLinks(read(id, locale).body),
      );
      expect([...(ar ?? [])].sort()).toEqual([...(en ?? [])].sort());
      for (const href of en ?? []) {
        const article = /^\/docs\/([^/#?]+)/.exec(href)?.[1];
        if (article) expect(ids).toContain(article);
      }
    });

    it("uses the glossary's Arabic terms", () => {
      const { frontmatter, body } = read(id, "ar");
      expect(`${frontmatter}\n${body}`).not.toMatch(BANNED_AR);
    });
  });
});

/** A channel that is not open yet says so before its first step (#1161). */
describe.each([
  ["salla-store", claims.orderStatusLive],
  ["connect-whatsapp", claims.whatsappLive],
] as const)("%s", (id, isLive) => {
  it.each(LOCALES)("opens with a not-open notice until live (%s)", (locale) => {
    // A Windows checkout can end its lines with \r\n.
    const raw = readFileSync(
      new URL(`${id}/${locale}.mdx`, CONTENT),
      "utf8",
    ).replaceAll("\r\n", "\n");
    const body = raw.replace(/\r\n/g, "\n").split("\n---\n")[1] ?? "";
    expect(body.trimStart().startsWith("> ")).toBe(!isLive);
  });
});
