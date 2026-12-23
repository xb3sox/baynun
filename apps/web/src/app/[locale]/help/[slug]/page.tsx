import { notFound } from "next/navigation";

import { HELP_SEARCH_MAX_CHARS } from "@workspace/shared/constants";
import { helpCenterPath } from "@workspace/shared/utils";

import { getTranslation } from "~/lib/i18n";
import { getMetadata, noindexMetadata } from "~/lib/metadata";
import { isolate } from "~/modules/agents/lib/knowledge";
import { TurboLink } from "~/modules/common/turbo-link";
import { HelpCenterShell } from "~/modules/help-center/components/help-center-shell";
import { HelpItemList } from "~/modules/help-center/components/help-item-list";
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
  if (!center) return noindexMetadata;

  const { t } = await getTranslation({ locale, ns: "marketing" });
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
  const { locale, slug } = await params;
  // Longer input is cut, not refused: the page still answers.
  const query = firstSearchValue((await searchParams).q)?.slice(
    0,
    HELP_SEARCH_MAX_CHARS,
  );
  const center = await getHelpCenter(fromRouteParam(slug), query);
  if (!center) notFound();

  const { t } = await getTranslation({ locale, ns: "marketing" });
  const kindLabel = (kind: "article" | "qa") => t(`helpCenter.kind.${kind}`);
  const workspaceSlug = center.workspace.slug;

  return (
    <HelpCenterShell workspace={center.workspace} query={query}>
      <h1 className="mb-6 text-2xl font-semibold">{t("helpCenter.heading")}</h1>
      {center.results && query && (
        <section aria-labelledby="help-results" className="mb-10">
          <h2 id="help-results" className="mb-3 text-lg font-semibold">
            {t("helpCenter.results", { query: isolate(query) })}
          </h2>
          {center.results.length > 0 ? (
            <HelpItemList
              workspaceSlug={workspaceSlug}
              items={center.results}
              kindLabel={kindLabel}
            />
          ) : (
            <div className="bg-muted flex flex-col items-start gap-2 rounded-lg p-4">
              <p role="status">{t("helpCenter.noResults")}</p>
              {center.supportSlug && (
                <TurboLink
                  className="text-primary inline-flex min-h-11 items-center underline"
                  href={`/chat/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(center.supportSlug)}`}
                >
                  {t("helpCenter.chat", {
                    name: isolate(center.workspace.name),
                  })}
                </TurboLink>
              )}
              <TurboLink
                className="text-primary inline-flex min-h-11 items-center underline"
                href={helpCenterPath(workspaceSlug)}
              >
                {t("helpCenter.clear")}
              </TurboLink>
            </div>
          )}
        </section>
      )}
      <section aria-labelledby="help-all">
        <h2 id="help-all" className="mb-3 text-lg font-semibold">
          {t("helpCenter.allArticles")}
        </h2>
        <HelpItemList
          workspaceSlug={workspaceSlug}
          items={center.articles}
          kindLabel={kindLabel}
        />
      </section>
    </HelpCenterShell>
  );
}
