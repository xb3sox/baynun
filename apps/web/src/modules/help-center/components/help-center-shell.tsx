import { localizeHref } from "@workspace/i18n";
import { HELP_SEARCH_MAX_CHARS } from "@workspace/shared/constants";
import { helpCenterPath } from "@workspace/shared/utils";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";

import { getLocale, getTranslation } from "~/lib/i18n";
import { isolate } from "~/modules/agents/lib/knowledge";
import { SkipLink } from "~/modules/common/skip-link";
import { TurboLink } from "~/modules/common/turbo-link";

/**
 * The public help center frame (#520): the workspace's name linking home,
 * a search form that works without JavaScript (GET `?q=`), and the page.
 * Workspace text is the customer's own, so its direction is per element.
 */
export async function HelpCenterShell({
  workspace,
  query,
  children,
}: {
  workspace: { name: string; slug: string };
  query?: string;
  children: React.ReactNode;
}) {
  const locale = await getLocale();
  const { t } = await getTranslation({ locale, ns: "marketing" });
  const home = helpCenterPath(workspace.slug);

  return (
    <div className="bg-background flex min-h-svh flex-col">
      <SkipLink />
      <header className="bg-muted/40 border-b">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-8">
          <TurboLink
            href={home}
            className="focus-visible:outline-ring flex items-center gap-2 self-start rounded-sm text-lg font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <Icons.LifeBuoy aria-hidden className="size-5" />
            {/* Not `dir="auto"`: it reads the name's direction, isolated or not. */}
            <span>
              {t("helpCenter.title", { name: isolate(workspace.name) })}
            </span>
          </TurboLink>
          <form
            role="search"
            method="get"
            action={localizeHref(home, locale)}
            className="flex gap-2"
          >
            <label htmlFor="help-center-search" className="sr-only">
              {t("helpCenter.searchLabel")}
            </label>
            <Input
              id="help-center-search"
              type="search"
              name="q"
              dir="auto"
              maxLength={HELP_SEARCH_MAX_CHARS}
              defaultValue={query}
              placeholder={t("helpCenter.searchPlaceholder")}
              className="bg-background min-h-11 min-w-0 flex-1 text-base"
            />
            <button
              type="submit"
              className={buttonVariants({ className: "min-h-11" })}
            >
              <Icons.Search aria-hidden />
              {t("helpCenter.searchSubmit")}
            </button>
          </form>
        </div>
      </header>
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 outline-none"
      >
        {children}
      </main>
    </div>
  );
}
