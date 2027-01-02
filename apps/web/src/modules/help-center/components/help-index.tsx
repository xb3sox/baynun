import { helpCenterPath } from "@workspace/shared/utils";
import { buttonVariants } from "@workspace/ui-web/button";

import { getTranslation } from "~/lib/i18n";
import { isolate } from "~/modules/agents/lib/knowledge";
import { TurboLink } from "~/modules/common/turbo-link";
import { HelpCenterShell } from "~/modules/help-center/components/help-center-shell";
import { HelpItemList } from "~/modules/help-center/components/help-item-list";
import { HelpSearch } from "~/modules/help-center/components/help-search";
import { supportChatPath } from "~/modules/help-center/lib/params";

import type { HelpCenter } from "@workspace/api/schema";

interface HelpIndexProps {
  readonly center: HelpCenter;
  readonly query?: string;
}

/** Everything a business published, or what a search found in it. */
export async function HelpIndex({ center, query }: HelpIndexProps) {
  const { t } = await getTranslation({ ns: "marketing" });
  const { workspace, supportSlug, results } = center;
  const qaLabel = t("helpCenter.kind.qa");
  const hasSearched = !!results && !!query;
  const hasResults = hasSearched && results.length > 0;

  return (
    <HelpCenterShell workspace={workspace} supportSlug={supportSlug}>
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
        {t("helpCenter.heading")}
      </h1>
      <HelpSearch
        workspaceSlug={workspace.slug}
        query={query}
        className="mt-5"
      />
      {hasSearched ? (
        <section aria-labelledby="help-results" className="mt-10">
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <h2
              id="help-results"
              className="min-w-0 font-semibold wrap-anywhere"
            >
              {t("helpCenter.results", { query: isolate(query) })}
            </h2>
            <TurboLink
              href={helpCenterPath(workspace.slug)}
              className={buttonVariants({
                variant: "ghost",
                size: "sm",
                className: "-mx-3",
              })}
            >
              {t("helpCenter.clear")}
            </TurboLink>
          </div>
          {hasResults ? (
            <HelpItemList
              workspaceSlug={workspace.slug}
              items={results}
              qaLabel={qaLabel}
            />
          ) : (
            <div className="mt-2 flex flex-col items-start gap-4">
              <p role="status" className="text-muted-foreground text-sm">
                {t("helpCenter.noResults")}
              </p>
              {supportSlug ? (
                <TurboLink
                  href={supportChatPath(workspace.slug, supportSlug)}
                  className={buttonVariants()}
                >
                  {t("helpCenter.chatShort")}
                </TurboLink>
              ) : null}
            </div>
          )}
        </section>
      ) : null}
      {hasResults ? null : (
        <section aria-labelledby="help-all" className="mt-10">
          <h2 id="help-all" className="mb-1 font-semibold">
            {t("helpCenter.allArticles")}
          </h2>
          <HelpItemList
            workspaceSlug={workspace.slug}
            items={center.articles}
            qaLabel={qaLabel}
          />
        </section>
      )}
    </HelpCenterShell>
  );
}
