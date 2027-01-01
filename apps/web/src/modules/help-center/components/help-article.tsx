import { formatDate } from "@workspace/i18n";
import { helpCenterPath } from "@workspace/shared/utils";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@workspace/ui-web/accordion";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { getLocale, getTranslation } from "~/lib/i18n";
import { SafeMarkdown } from "~/modules/common/markdown/safe-markdown";
import { TurboLink } from "~/modules/common/turbo-link";
import { HelpCenterShell } from "~/modules/help-center/components/help-center-shell";
import { HelpSearch } from "~/modules/help-center/components/help-search";
import { supportChatPath } from "~/modules/help-center/lib/params";

import type { HelpArticle as HelpArticleData } from "@workspace/api/schema";

/** One published article's text, or the pairs of one Q&A set. */
export async function HelpArticle({
  article,
  workspace,
  supportSlug,
}: HelpArticleData) {
  const locale = await getLocale();
  const { t } = await getTranslation({ locale, ns: "marketing" });

  return (
    <HelpCenterShell
      workspace={workspace}
      supportSlug={supportSlug}
      search={<HelpSearch workspaceSlug={workspace.slug} />}
    >
      <TurboLink
        href={helpCenterPath(workspace.slug)}
        className="text-muted-foreground hover:text-foreground focus-visible:outline-ring mb-4 inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <Icons.ArrowLeft aria-hidden className="size-4 rtl:-scale-x-100" />
        {t("helpCenter.back")}
      </TurboLink>
      <article className="wrap-anywhere">
        <header className="mb-8 flex flex-col gap-2">
          <h1
            className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl"
            dir="auto"
          >
            {article.title}
          </h1>
          <p className="text-muted-foreground text-xs">
            {article.kind === "qa" ? `${t("helpCenter.kind.qa")} · ` : null}
            <time dateTime={article.updatedAt}>
              {t("helpCenter.updated", {
                date: formatDate(article.updatedAt, locale),
              })}
            </time>
          </p>
        </header>
        {article.body !== null ? (
          <SafeMarkdown className={PROSE}>{article.body}</SafeMarkdown>
        ) : null}
        {article.pairs.length > 0 ? (
          <Accordion multiple className="border-y">
            {article.pairs.map((pair, index) => (
              <AccordionItem key={index} value={String(index)}>
                <AccordionTrigger className="min-h-12 gap-4 text-base">
                  <span dir="auto">{pair.question}</span>
                </AccordionTrigger>
                <AccordionContent keepMounted>
                  <SafeMarkdown className={PROSE}>{pair.answer}</SafeMarkdown>
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        ) : null}
      </article>
      {supportSlug ? (
        <aside className="mt-12 flex flex-wrap items-center justify-between gap-3 border-t pt-6">
          <p className="font-medium">{t("helpCenter.more")}</p>
          <TurboLink
            href={supportChatPath(workspace.slug, supportSlug)}
            className={buttonVariants({ className: "max-sm:w-full" })}
          >
            {t("helpCenter.chatShort")}
          </TurboLink>
        </aside>
      ) : null}
    </HelpCenterShell>
  );
}

/**
 * Room to read: the markdown's own size and lines are a chat bubble's. A table
 * keeps one frame instead of the renderer's two.
 */
const PROSE = [
  "[--typeset-leading:1.7] [--typeset-size:1rem]",
  "rtl:[--typeset-leading:1.8] rtl:[--typeset-size:1.0625rem]",
  "[&_li]:py-0 [&_table]:mt-0",
  "[&_[data-streamdown=table-wrapper]]:border-0 [&_[data-streamdown=table-wrapper]]:bg-transparent [&_[data-streamdown=table-wrapper]]:p-0",
].join(" ");
