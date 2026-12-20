import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { config } from "../src/config";
import {
  assertLegacyRef,
  deepMerge,
  flatten,
  isTree,
  LEGACY_TAG,
  LITERAL_TOKENS,
  toI18next,
} from "./migrate-legacy-dicts";

const TRANSLATIONS = join(__dirname, "../src/translations");

const missing = (): string => {
  throw new Error("fatal: Not a valid object name");
};

describe("migrate-legacy-dicts", () => {
  it("tells how to fetch the legacy tag when its commit is missing", () => {
    expect(() => assertLegacyRef(missing)).toThrow(
      `git fetch origin tag ${LEGACY_TAG}`,
    );
  });

  it("accepts a reachable legacy commit", () => {
    expect(() => assertLegacyRef(() => "commit\n")).not.toThrow();
  });

  it("lets later overlays win per key, like the legacy deepMerge", () => {
    const base = { inbox: { title: "المحادثات", empty: "فارغ" } };
    const overlay = {
      inbox: { title: "صندوق الوارد" },
      chat: { send: "إرسال" },
    };

    expect(deepMerge(base, overlay)).toEqual({
      inbox: { title: "صندوق الوارد", empty: "فارغ" },
      chat: { send: "إرسال" },
    });
  });

  it("rewrites legacy {var} placeholders to i18next {{var}}", () => {
    expect(toI18next("{used} من {limit}")).toBe("{{used}} من {{limit}}");
    expect(toI18next("already {{n}}")).toBe("already {{n}}");
    expect(toI18next("no braces")).toBe("no braces");
  });

  it("keeps the literal {query} token users type into custom actions", () => {
    expect(toI18next("Use {query} for {name}")).toBe(
      "Use {query} for {{name}}",
    );
  });

  it("flattens nested trees into dotted keys", () => {
    expect([...flatten({ a: { b: "x", c: { d: "y" } } })]).toEqual([
      ["a.b", "x"],
      ["a.c.d", "y"],
    ]);
  });
});

describe("migrated namespaces", () => {
  it("registers the agents, inbox and widget namespaces", () => {
    expect(config.namespaces).toEqual(
      expect.arrayContaining(["agents", "inbox", "widget"]),
    );
  });

  it.each(config.locales)(
    "%s has no legacy single-brace placeholders",
    (locale) => {
      const leftovers = readdirSync(join(TRANSLATIONS, locale))
        .filter((file) => file.endsWith(".json"))
        .flatMap((file) => {
          const tree: unknown = JSON.parse(
            readFileSync(join(TRANSLATIONS, locale, file), "utf8"),
          );
          if (!isTree(tree)) return [];
          return [...flatten(tree)]
            .filter(([, value]) =>
              [...value.matchAll(/(?<!\{)\{(\w+)\}(?!\})/g)].some(
                ([, name]) => !LITERAL_TOKENS.has(name ?? ""),
              ),
            )
            .map(([key]) => `${file}:${key}`);
        });

      expect(leftovers).toEqual([]);
    },
  );
});
