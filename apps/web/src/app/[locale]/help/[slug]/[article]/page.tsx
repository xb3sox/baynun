import { notFound } from "next/navigation";

import { helpCenterPath } from "@workspace/shared/utils";

import { getTranslation } from "~/lib/i18n";
import { getMetadata, noindexMetadata } from "~/lib/metadata";
import { HelpArticle } from "~/modules/help-center/components/help-article";
import { getHelpArticle } from "~/modules/help-center/lib/help-center";
import { articleDescription } from "~/modules/help-center/lib/metadata";
import { fromRouteParam } from "~/modules/help-center/lib/params";

import type { Metadata } from "next";

type Params = Promise<{ locale: string; slug: string; article: string }>;

export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const { locale, slug, article } = await params;
  const found = await getHelpArticle(
    fromRouteParam(slug),
    fromRouteParam(article),
  );
  if (!found) {
    const { t } = await getTranslation({ locale, ns: "marketing" });
    return { ...noindexMetadata, title: t("helpCenter.articleNotFound.title") };
  }

  return getMetadata({
    title: found.article.title,
    description: articleDescription(found.article),
    canonical: helpCenterPath(found.workspace.slug, found.article.slug),
    type: "article",
  })({ params });
}

/**
 * One published help center item (#520): an article's text or a Q&A set's
 * pairs, rendered with the app's safe markdown (no HTML, no images, only
 * safe links). Anything not published reads as not found.
 */
export default async function HelpArticlePage({ params }: { params: Params }) {
  const { slug, article } = await params;
  const found = await getHelpArticle(
    fromRouteParam(slug),
    fromRouteParam(article),
  );
  if (!found) notFound();

  return <HelpArticle {...found} />;
}
