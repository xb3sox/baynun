import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { config } from "@workspace/i18n";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";

import { pathsConfig } from "~/config/paths";
import { FooterNavigation } from "~/modules/marketing/layout/footer/navigation";

import type { ReactNode } from "react";

vi.mock("../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/en" }));
vi.mock("@c15t/nextjs", () => ({ ConsentDialogLink: () => null }));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: ReactNode }) =>
    createElement("a", { href }, children),
}));

const root = new URL("../../../../", import.meta.url);
const collections = new URL("packages/cms/src/collections/", root);
const contentDir = new URL("legal/content/", collections);
const slugs = readdirSync(contentDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const read = (url: URL) => readFileSync(url, "utf8");
const statusOf = (slug: string, locale: string) =>
  /^status: (\w+)\r?$/m.exec(
    read(new URL(`${slug}/${locale}.mdx`, contentDir)),
  )?.[1];
const published = slugs.filter((slug) =>
  config.locales.every((locale) => statusOf(slug, locale) === "published"),
);
const hidden = slugs.filter((slug) => !published.includes(slug));

/** Files under `dir` that can put a link in front of a visitor. */
const sources = (dir: URL): URL[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const url = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, dir);
    if (entry.isDirectory()) return sources(url);
    return /\.(tsx?|mdx|json)$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
      ? [url]
      : [];
  });

const footerLinks = (publishedSlugs: readonly string[]) =>
  [
    ...renderToStaticMarkup(
      createElement(FooterNavigation, {
        publishedLegal: publishedSlugs,
        hasPosts: false,
      }),
    ).matchAll(/href="([^"]*)"/g),
  ].map(([, href]) => href);
const help = pathsConfig.marketing.docs.article("privacy-and-data");

describe("legal content", () => {
  it("has the seven pages", () => {
    expect(slugs.sort()).toEqual([
      "beta-agreement",
      "cookie-policy",
      "data-processing-agreement",
      "privacy-policy",
      "refund-policy",
      "sub-processors",
      "terms-and-conditions",
    ]);
  });

  it.each(slugs)("%s has one status in every locale", (slug) => {
    for (const locale of config.locales) {
      expect(statusOf(slug, locale)).toMatch(/^(draft|published)$/);
      expect(statusOf(slug, locale)).toBe(statusOf(slug, "en"));
      // The visible date comes from git history, never from the text.
      expect(read(new URL(`${slug}/${locale}.mdx`, contentDir))).not.toMatch(
        /^(date|updated|lastUpdated):/m,
      );
    }
  });

  // Every hidden page's links point here.
  it("publishes the beta agreement and the privacy help page", () => {
    expect(published).toContain("beta-agreement");
    for (const locale of config.locales) {
      const help = new URL(
        `docs/content/privacy-and-data/${locale}.mdx`,
        collections,
      );
      expect(read(help)).toMatch(/^status: published\r?$/m);
    }
  });

  // The accept checkbox links to it (#1031): a draft page answers 404.
  it.skipIf(!CURRENT_AGREEMENT)(
    "publishes the agreement people accept in every locale",
    () => {
      expect(published).toContain(CURRENT_AGREEMENT?.slug);
    },
  );

  // What people accept is stored as this date (#1031).
  it.skipIf(!CURRENT_AGREEMENT).each(config.locales)(
    "shows the version people accept (%s)",
    (locale) => {
      const { slug, version } = CURRENT_AGREEMENT!;
      const shown = new Intl.DateTimeFormat(
        locale === "ar" ? "ar-u-nu-latn-ca-gregory" : "en-GB",
        { dateStyle: "long", timeZone: "UTC" },
      ).format(new Date(version));
      expect(read(new URL(`${slug}/${locale}.mdx`, contentDir))).toContain(
        shown,
      );
    },
  );

  it("links the published pages from the footer, and no hidden one", () => {
    const links = footerLinks(published);
    for (const slug of published) {
      expect(links).toContain(pathsConfig.marketing.legal(slug));
    }
    for (const slug of hidden) {
      expect(links).not.toContain(pathsConfig.marketing.legal(slug));
    }
  });

  it("links a page from the footer as soon as it is published", () => {
    const links = footerLinks(slugs);
    for (const slug of slugs) {
      expect(links).toContain(pathsConfig.marketing.legal(slug));
    }
    expect(links).not.toContain(help);
  });

  it("links the privacy help page while the privacy policy is hidden", () => {
    expect(footerLinks(["beta-agreement"])).toContain(help);
  });

  it("writes no link to a hidden page by hand", () => {
    const files = [
      ...sources(new URL("apps/web/src/", root)),
      ...sources(new URL("apps/web/widget/src/", root)),
      new URL("apps/web/c15t.config.ts", root),
      ...sources(new URL("packages/i18n/src/translations/", root)),
      ...sources(new URL("packages/email/src/", root)),
      ...["blog", "changelog", "docs"].flatMap((name) =>
        sources(new URL(`${name}/content/`, collections)),
      ),
      // A hidden page may link to another one; a shown page may not.
      ...published.flatMap((slug) => sources(new URL(`${slug}/`, contentDir))),
    ];
    expect(files.every((file) => existsSync(file))).toBe(true);
    const offenders = files.flatMap((file) => {
      const text = read(file);
      return hidden
        .filter(
          (slug) =>
            text.includes(`/legal/${slug}`) ||
            text.includes(`legal("${slug}")`),
        )
        .map((slug) => `${file.href.slice(root.href.length)}: ${slug}`);
    });
    expect(offenders).toEqual([]);
  });

  // Issue #671: every chat model provider (packages/api model-id.ts) is
  // a listed sub-processor with where it processes chat data.
  it.each(config.locales)("lists every model provider (%s)", (locale) => {
    const mdx = read(new URL(`sub-processors/${locale}.mdx`, contentDir));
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
