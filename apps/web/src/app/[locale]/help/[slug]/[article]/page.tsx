import { notFound } from "next/navigation";

import { formatDate } from "@workspace/i18n";
import { helpCenterPath } from "@workspace/shared/utils";
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from "@workspace/ui-web/accordion";
import { Icons } from "@workspace/ui-web/icons";

import { getTranslation } from "~/lib/i18n";
import { getMetadata, noindexMetadata } from "~/lib/metadata";
import { isolate } from "~/modules/agents/lib/knowledge";
import { SafeMarkdown } from "~/modules/common/markdown/safe-markdown";
import { TurboLink } from "~/modules/common/turbo-link";
import { HelpCenterShell } from "~/modules/help-center/components/help-center-shell";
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
  const { slug, article } = await params;
  const found = await getHelpArticle(
    fromRouteParam(slug),
    fromRouteParam(article),
  );
  if (!found) return noindexMetadata;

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
  const { locale, slug, article } = await params;
  const found = await getHelpArticle(
    fromRouteParam(slug),
    fromRouteParam(article),
  );
  if (!found) notFound();

  const { t } = await getTranslation({ locale, ns: "marketing" });
  const item = found.article;

  return (
    <HelpCenterShell workspace={found.workspace}>
      <TurboLink
        href={helpCenterPath(found.workspace.slug)}
        className="text-muted-foreground focus-visible:outline-ring mb-5 inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <Icons.ArrowLeft aria-hidden className="size-4 rtl:-scale-x-100" />
        {t("helpCenter.back")}
      </TurboLink>
      <article className="wrap-anywhere">
        <header className="mb-6 flex flex-col gap-2">
          <h1 className="text-2xl font-semibold text-balance" dir="auto">
            {item.title}
          </h1>
          <p className="text-muted-foreground text-sm">
            {t(`helpCenter.kind.${item.kind}`)} ·{" "}
            <time dateTime={item.updatedAt}>
              {t("helpCenter.updated", {
                date: formatDate(item.updatedAt, locale),
              })}
            </time>
          </p>
        </header>
        {item.body !== null && <SafeMarkdown>{item.body}</SafeMarkdown>}
        {item.pairs.length > 0 && (
          <Accordion multiple className="border-t">
            {item.pairs.map((pair, index) => (
              <AccordionItem
                key={index}
                value={String(index)}
                className="border-b"
              >
                <AccordionTrigger className="min-h-12 text-start text-base font-semibold">
                  <span dir="auto">{pair.question}</span>
                </AccordionTrigger>
                <AccordionContent keepMounted>
                  <SafeMarkdown>{pair.answer}</SafeMarkdown>
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        )}
      </article>
      {found.supportSlug && (
        <TurboLink
          className="text-primary mt-6 inline-flex min-h-11 items-center underline underline-offset-4"
          href={`/chat/${encodeURIComponent(found.workspace.slug)}/${encodeURIComponent(found.supportSlug)}`}
        >
          {t("helpCenter.chat", { name: isolate(found.workspace.name) })}
        </TurboLink>
      )}
    </HelpCenterShell>
  );
}
