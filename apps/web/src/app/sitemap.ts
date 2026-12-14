import {
  CollectionType,
  comparisons,
  ContentStatus,
  getContentItems,
} from "@workspace/cms";
import { config } from "@workspace/i18n";

import { IS_COMPARISONS_PUBLISHED } from "~/config/comparisons";
import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { isDocPublished } from "~/lib/docs-visibility";
import { seoOptions } from "~/lib/metadata";
import { buildSitemap } from "~/lib/seo";
import { IS_PRICING_PUBLISHED } from "~/modules/billing/pricing/plans";

import type { MetadataRoute } from "next";
import type { SitemapRoute } from "~/lib/seo";

/**
 * Built per request, not at build time: flagged help articles (Zapier,
 * issue #771) follow the runtime env, not the one the image was built with.
 */
export const dynamic = "force-dynamic";

/** Slugs of a collection with the languages each one exists in. */
const getContentRoutes = (
  collection: CollectionType,
  toPath: (slug: string) => string,
  isShown: (slug: string) => boolean = () => true,
): SitemapRoute[] => {
  const bySlug = new Map<string, { locales: string[]; modified: Date }>();

  for (const locale of config.locales) {
    const { items } = getContentItems({
      collection,
      status: ContentStatus.PUBLISHED,
      locale,
    });

    for (const item of items) {
      if (!isShown(item.slug)) continue;
      const entry = bySlug.get(item.slug) ?? {
        locales: [],
        modified: new Date(0),
      };
      const modified = new Date(item.lastModifiedAt);
      entry.locales.push(locale);
      entry.modified = modified > entry.modified ? modified : entry.modified;
      bySlug.set(item.slug, entry);
    }
  }

  return [...bySlug].map(([slug, { locales, modified }]) => ({
    path: toPath(slug),
    locales,
    lastModified: modified,
  }));
};

/**
 * Every indexable public URL in each language. Noindex pages (pricing until
 * published, auth, dashboard, hosted chat, invoices) are left out on purpose.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const blogPosts = getContentRoutes(
    CollectionType.BLOG,
    pathsConfig.marketing.blog.post,
  );
  // An empty blog is noindex, so it is only listed in languages with posts.
  const blogLocales = getContentLocales(CollectionType.BLOG);
  const docsLocales = getContentLocales(CollectionType.DOCS);
  const changelogLocales = getContentLocales(CollectionType.CHANGELOG);

  return buildSitemap(seoOptions, [
    { path: pathsConfig.index, locales: config.locales },
    ...(IS_PRICING_PUBLISHED
      ? [{ path: pathsConfig.marketing.pricing, locales: config.locales }]
      : []),
    { path: pathsConfig.marketing.contact, locales: config.locales },
    { path: pathsConfig.marketing.security, locales: config.locales },
    { path: pathsConfig.marketing.challenge, locales: config.locales },
    ...(blogLocales.length
      ? [{ path: pathsConfig.marketing.blog.index, locales: blogLocales }]
      : []),
    ...blogPosts,
    ...(docsLocales.length
      ? [{ path: pathsConfig.marketing.docs.index, locales: docsLocales }]
      : []),
    ...getContentRoutes(
      CollectionType.DOCS,
      pathsConfig.marketing.docs.article,
      isDocPublished,
    ),
    ...(changelogLocales.length
      ? [
          {
            path: pathsConfig.marketing.changelog.index,
            locales: changelogLocales,
          },
        ]
      : []),
    ...getContentRoutes(CollectionType.LEGAL, pathsConfig.marketing.legal),
    // Competitor pages stay out until #124 approves naming competitors.
    ...(IS_COMPARISONS_PUBLISHED ? comparisons : []).flatMap(({ slug }) => [
      { path: pathsConfig.marketing.compare(slug), locales: config.locales },
      {
        path: pathsConfig.marketing.alternatives(slug),
        locales: config.locales,
      },
    ]),
  ]);
}
