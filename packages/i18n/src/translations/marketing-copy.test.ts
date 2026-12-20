import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { config } from "../config";

/**
 * Landing copy rules (#132, audit MKT-14): the page claims 24/7 at most once,
 * Arabic says «بدون برمجة» (never «بدون كود»), and the closing CTA does not
 * repeat the hero CTA word for word.
 */

const LOCALES = ["ar", "en"] as const;
const TWENTY_FOUR_SEVEN = /24\s*\/\s*7/g;
const NO_CODE_AR = /بدون\s+(?:ال)?كود/;

type Tree = { [key: string]: string | Tree };

const read = (locale: string, namespace: string): Tree =>
  JSON.parse(
    readFileSync(join(__dirname, locale, `${namespace}.json`), "utf8"),
  ) as Tree;

const collect = (tree: Tree, prefix = ""): { key: string; value: string }[] =>
  Object.entries(tree).flatMap(([key, value]) =>
    typeof value === "string"
      ? [{ key: `${prefix}${key}`, value }]
      : collect(value, `${prefix}${key}.`),
  );

const valueAt = (entries: { key: string; value: string }[], key: string) =>
  entries.find((entry) => entry.key === key)?.value;

describe.each(LOCALES)("marketing copy (%s)", (locale) => {
  const marketing = collect(read(locale, "marketing"));

  it("claims 24/7 at most once on the landing page", () => {
    // `landing.meta` is the search snippet, not page body.
    const hits = marketing
      .filter(
        ({ key }) =>
          key.startsWith("landing.") && !key.startsWith("landing.meta."),
      )
      .flatMap(({ key, value }) =>
        [...value.matchAll(TWENTY_FOUR_SEVEN)].map(() => key),
      );
    // Every hit after the first is a repeat; the keys show where.
    expect(hits.slice(1)).toEqual([]);
  });

  it("gives the closing CTA a different label from the hero CTA", () => {
    const hero = valueAt(marketing, "landing.hero.primaryCta");
    const final = valueAt(marketing, "landing.final.cta");
    expect(hero).toBeTruthy();
    expect(final).toBeTruthy();
    expect(final?.trim()).not.toBe(hero?.trim());
  });
});

describe("Arabic no-code wording", () => {
  it.each(config.namespaces)(
    "ar/%s says «بدون برمجة», not «بدون كود»",
    (namespace) => {
      const offenders = collect(read("ar", namespace))
        .filter(({ value }) => NO_CODE_AR.test(value))
        .map(({ key, value }) => `${key} = "${value}"`);
      expect(offenders).toEqual([]);
    },
  );
});

/**
 * #909 (owner decision in #121): the agent records an appointment request that
 * the team confirms. Marketing and billing copy never says it books.
 */
const BOOKING = {
  ar: /حجز|حجوزات|يحجز|نحجز/,
  en: /\bbook(?:s|ed|ing|ings)?\b/i,
} as const;

describe.each(LOCALES)("no booking claim (%s)", (locale) => {
  it.each(["marketing", "billing"])("%s never says the agent books", (ns) => {
    const offenders = collect(read(locale, ns))
      .filter(({ value }) => BOOKING[locale].test(value))
      .map(({ key, value }) => `${key} = "${value}"`);
    expect(offenders).toEqual([]);
  });
});
