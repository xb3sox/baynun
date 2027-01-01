import { helpCenterPath } from "@workspace/shared/utils";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";

import { getTranslation } from "~/lib/i18n";
import { isolate } from "~/modules/agents/lib/knowledge";
import { SkipLink } from "~/modules/common/skip-link";
import { TurboLink } from "~/modules/common/turbo-link";
import { supportChatPath } from "~/modules/help-center/lib/params";

interface HelpCenterShellProps {
  readonly workspace: { name: string; slug: string };
  /** The published agent customers can ask, when there is one. */
  readonly supportSlug?: string | null;
  /** Above the page itself: the search of an article. */
  readonly search?: React.ReactNode;
  readonly children: React.ReactNode;
}

/**
 * The public help center frame (#520): the workspace's name linking home,
 * its chat, and the page. It is the business's page, so Baynun is not on it.
 */
export async function HelpCenterShell({
  workspace,
  supportSlug,
  search,
  children,
}: HelpCenterShellProps) {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <div className="bg-background flex min-h-svh flex-col">
      <SkipLink />
      <header className="border-b">
        <div className="mx-auto flex h-14 w-full max-w-180 items-center justify-between gap-4 px-4">
          <TurboLink
            href={helpCenterPath(workspace.slug)}
            className="focus-visible:outline-ring min-w-0 truncate rounded-sm py-2.5 text-sm font-semibold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {/* Not `dir="auto"`: it reads the name's direction, isolated or not. */}
            <span>
              {t("helpCenter.title", { name: isolate(workspace.name) })}
            </span>
          </TurboLink>
          {supportSlug ? (
            <TurboLink
              href={supportChatPath(workspace.slug, supportSlug)}
              className={buttonVariants({
                variant: "ghost",
                className: "-me-3.5",
              })}
            >
              {t("helpCenter.chatShort")}
            </TurboLink>
          ) : null}
        </div>
      </header>
      {search ? (
        <div className="mx-auto w-full max-w-180 px-4 pt-6">{search}</div>
      ) : null}
      <main
        id="main"
        tabIndex={-1}
        className={cn(
          "mx-auto w-full max-w-180 flex-1 px-4 outline-none",
          search ? "pt-2 pb-10" : "py-8 sm:py-12",
        )}
      >
        {children}
      </main>
    </div>
  );
}
