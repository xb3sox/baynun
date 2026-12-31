import { notFound } from "next/navigation";

import { HELP_SEARCH_MAX_CHARS } from "@workspace/shared/constants";
import { helpCenterPath } from "@workspace/shared/utils";

import { getTranslation } from "~/lib/i18n";
import { getMetadata, noindexMetadata } from "~/lib/metadata";
import { HelpIndex } from "~/modules/help-center/components/help-index";
import { getHelpCenter } from "~/modules/help-center/lib/help-center";
import {
  firstSearchValue,
  fromRouteParam,
} from "~/modules/help-center/lib/params";

import type { Metadata } from "next";

type Params = Promise<{ locale: string; slug: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}): Promise<Metadata> {
  const { locale, slug } = await params;
  const center = await getHelpCenter(fromRouteParam(slug));
  const { t } = await getTranslation({ locale, ns: "marketing" });
  if (!center) {
    return { ...noindexMetadata, title: t("helpCenter.notFound.title") };
  }

  const name = center.workspace.name;
  return getMetadata({
    title: t("helpCenter.title", { name }),
    description: t("helpCenter.description", { name }),
    canonical: helpCenterPath(center.workspace.slug),
    // A search result page is not a page of its own.
    robots: firstSearchValue((await searchParams).q)
      ? "noindex-follow"
      : undefined,
  })({ params });
}

/**
 * A workspace's public help center (#520): its published articles and Q&A
 * sets, and full-text search over them. Unknown workspaces, and those with
 * nothing published, are not found.
 */
export default async function HelpCenterPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const { slug } = await params;
  // Longer input is cut, not refused: the page still answers.
  const query = firstSearchValue((await searchParams).q)?.slice(
    0,
    HELP_SEARCH_MAX_CHARS,
  );
  const center = await getHelpCenter(fromRouteParam(slug), query);
  if (!center) notFound();

  return <HelpIndex center={center} query={query} />;
}
