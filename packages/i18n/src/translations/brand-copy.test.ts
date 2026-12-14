import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { BRAND } from "@workspace/shared/constants";

import { config } from "../config";

/**
 * The product is Baynun · بَيْنُون (#658): the translations name it as
 * `BRAND` does, and the old name Wasil is gone from every value.
 */

type Tree = { [key: string]: string | Tree };

const read = (locale: string, namespace: string): Tree =>
  JSON.parse(
    readFileSync(join(__dirname, locale, `${namespace}.json`), "utf8"),
  ) as Tree;

const values = (tree: Tree): string[] =>
  Object.values(tree).flatMap((value) =>
    typeof value === "string" ? [value] : values(value),
  );

/** "Wasil", or "واصل" with an attached و/ب/ل (not تواصل or the verb «واصل التجربة»). */
const OLD_NAME =
  /\bWasil\b|wasil\.ai|(?<!\p{L})[وبل]?واصل(?!\p{L})(?! التجربة)/u;

const NAMES = { ar: BRAND.nameAr, en: BRAND.name } as const;

describe("brand name in translations (#658)", () => {
  it.each(config.locales)("names the product as BRAND in %s", (locale) => {
    expect(read(locale, "common").wordmark).toBe(NAMES[locale]);
    expect((read(locale, "marketing").product as Tree).title).toBe(
      NAMES[locale],
    );
  });

  it.each(config.locales)("no longer says Wasil in %s", (locale) => {
    const left = config.namespaces.flatMap((namespace) =>
      values(read(locale, namespace)).filter((value) => OLD_NAME.test(value)),
    );
    expect(left).toEqual([]);
  });
});
