import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { config } from "@workspace/i18n";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";

import { pathsConfig } from "~/config/paths";

const contentDir = new URL(
  "../../../../packages/cms/src/collections/legal/content/",
  import.meta.url,
);
const slugs = readdirSync(contentDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

describe("legal content", () => {
  it("has the six launch pages", () => {
    expect(slugs.sort()).toEqual([
      "cookie-policy",
      "data-processing-agreement",
      "privacy-policy",
      "refund-policy",
      "sub-processors",
      "terms-and-conditions",
    ]);
  });

  it.each(slugs)("%s exists in every locale with a status", (slug) => {
    for (const locale of config.locales) {
      const mdx = readFileSync(new URL(`${slug}/${locale}.mdx`, contentDir), {
        encoding: "utf8",
      });
      expect(mdx).toMatch(/^status: (draft|published)$/m);
      // The visible date comes from git history, never from the text.
      expect(mdx).not.toMatch(/^(date|updated|lastUpdated):/m);
    }
  });

  // The accept checkbox links to it (#1031): a draft page answers 404.
  it.skipIf(!CURRENT_AGREEMENT)(
    "publishes the agreement people accept in every locale",
    () => {
      for (const locale of config.locales) {
        const mdx = readFileSync(
          new URL(`${CURRENT_AGREEMENT?.slug}/${locale}.mdx`, contentDir),
          { encoding: "utf8" },
        );
        expect(mdx).toMatch(/^status: published$/m);
      }
    },
  );

  it("links every legal page from the footer", () => {
    const source = readFileSync(
      new URL(
        "../modules/marketing/layout/footer/navigation.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    for (const slug of slugs) {
      expect(source).toContain(`legal("${slug}")`);
    }
    expect(pathsConfig.marketing.legal("x")).toBe("/legal/x");
  });

  // Issue #671: every chat model provider (packages/api model-id.ts) is
  // a listed sub-processor with where it processes chat data.
  it.each(config.locales)("lists every model provider (%s)", (locale) => {
    const mdx = readFileSync(
      new URL(`sub-processors/${locale}.mdx`, contentDir),
      "utf8",
    );
    const selfHosted =
      locale === "ar"
        ? "| خادم نماذج مستضاف ذاتيًا "
        : "| Self-hosted model server ";
    for (const provider of [
      "| OpenAI ",
      "| Anthropic ",
      "| Google (Gemini API) ",
      selfHosted,
    ]) {
      expect(mdx).toContain(provider);
    }
  });
});
