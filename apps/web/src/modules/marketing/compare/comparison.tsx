import { localize } from "@workspace/cms";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@workspace/ui-web/breadcrumb";
import { buttonVariants } from "@workspace/ui-web/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { buildComparisonJsonLd, toJsonLdScript } from "~/lib/json-ld";
import { seoOptions } from "~/lib/metadata";
import { toAbsoluteUrl } from "~/lib/seo";
import { TurboLink } from "~/modules/common/turbo-link";
import { CtaButton } from "~/modules/marketing/layout/cta-button";
import {
  Section,
  SectionBadge,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

import type { Comparison, LocalizedText } from "@workspace/cms";

export type ComparisonKind = "compare" | "alternatives";

interface ComparisonPageProps {
  readonly comparison: Comparison;
  readonly kind: ComparisonKind;
  readonly locale: string;
}

/**
 * Competitor comparison (#123): a dated, linked fact table, the FAQ, and on
 * the alternatives page the steps to move. Breadcrumb and FAQ JSON-LD mirror
 * what the page shows.
 */
export const ComparisonPage = async ({
  comparison,
  kind,
  locale,
}: ComparisonPageProps) => {
  const [{ t }, session, { t: common }] = await Promise.all([
    getTranslation({ ns: "marketing", locale }),
    getSession(),
    getTranslation({ ns: "common", locale }),
  ]);
  const text = (value: LocalizedText) => localize(value, locale);
  const name = comparison.competitor.name;
  const page = comparison[kind];
  const path = pathsConfig.marketing[kind](comparison.slug);
  const other: ComparisonKind = kind === "compare" ? "alternatives" : "compare";
  const formatDate = new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    dateStyle: "long",
    timeZone: "UTC",
  });

  const faq = comparison.faq.map((item) => ({
    id: item.id,
    question: text(item.question),
    answer: text(item.answer),
  }));
  const jsonLd = buildComparisonJsonLd({
    url: toAbsoluteUrl(seoOptions, locale, path),
    locale,
    breadcrumbs: [
      {
        name: t("compare.home"),
        url: toAbsoluteUrl(seoOptions, locale, pathsConfig.index),
      },
      { name: text(page.title), url: toAbsoluteUrl(seoOptions, locale, path) },
    ],
    faq,
  });

  return (
    <Section>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(jsonLd) }}
      />
      <SectionHeader>
        <Breadcrumb aria-label={common("breadcrumbLabel")}>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink render={<TurboLink href={pathsConfig.index} />}>
                {t("compare.home")}
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{text(page.title)}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <SectionBadge>
          {t(
            kind === "compare" ? "compare.badge" : "compare.alternativesBadge",
          )}
        </SectionBadge>
        <SectionTitle as="h1">{text(page.title)}</SectionTitle>
        <SectionDescription>{text(page.description)}</SectionDescription>
      </SectionHeader>

      <div className="flex w-full max-w-5xl flex-col gap-3">
        <Table className="block sm:table">
          <TableCaption className="text-pretty">
            {t("compare.table.caption", { name })}
          </TableCaption>
          <TableHeader className="max-sm:sr-only">
            <TableRow>
              <TableHead scope="col">{t("compare.table.feature")}</TableHead>
              <TableHead scope="col">{t("product.title")}</TableHead>
              <TableHead scope="col">{name}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="block sm:table-row-group">
            {comparison.rows.map((row) => (
              <TableRow
                key={row.id}
                className="block py-3 align-top sm:table-row sm:py-0"
              >
                <TableHead
                  scope="row"
                  className="block h-auto font-semibold whitespace-normal sm:table-cell"
                >
                  {text(row.label)}
                </TableHead>
                <TableCell className="block text-pretty whitespace-normal sm:table-cell sm:min-w-44">
                  <span className="text-muted-foreground block text-sm sm:hidden">
                    {t("product.title")}
                  </span>
                  {text(row.baynun)}
                </TableCell>
                <TableCell className="block text-pretty whitespace-normal sm:table-cell sm:min-w-44">
                  <span className="text-muted-foreground block text-sm sm:hidden">
                    <bdi>{name}</bdi>
                  </span>
                  <p>{text(row.competitor.value)}</p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    <a
                      href={row.competitor.source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary underline underline-offset-4"
                    >
                      {t("compare.table.source")}
                    </a>{" "}
                    (
                    <time dateTime={row.competitor.source.retrievedAt}>
                      {t("compare.table.read", {
                        date: formatDate.format(
                          new Date(row.competitor.source.retrievedAt),
                        ),
                      })}
                    </time>
                    )
                  </p>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="text-muted-foreground text-xs text-pretty">
          {t("compare.disclaimer", { name })}
        </p>
      </div>

      {kind === "alternatives" && (
        <div className="flex w-full max-w-3xl flex-col gap-4">
          <h2 className="text-2xl font-semibold tracking-tight">
            {t("compare.migration.title", { name })}
          </h2>
          <ol className="list-decimal space-y-2 ps-6">
            {comparison.migration.map((step) => (
              <li key={step.en} className="text-pretty">
                {text(step)}
              </li>
            ))}
          </ol>
        </div>
      )}

      <div id="faq" className="flex w-full max-w-3xl flex-col gap-4">
        <h2 className="text-2xl font-semibold tracking-tight">
          {t("compare.faqTitle")}
        </h2>
        <dl className="divide-y border-y">
          {faq.map((item) => (
            <div key={item.id} className="py-4">
              <dt className="font-semibold">{item.question}</dt>
              <dd className="text-muted-foreground mt-1 text-pretty">
                {item.answer}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="flex flex-col items-center gap-4 sm:flex-row">
        <CtaButton
          initialSession={session}
          label={t("landing.final.cta")}
          className={buttonVariants({ className: "h-11 px-6" })}
        />
        <TurboLink
          href={pathsConfig.marketing[other](comparison.slug)}
          className="text-primary font-medium underline underline-offset-4"
        >
          {kind === "compare"
            ? t("compare.toAlternatives", { name })
            : t("compare.toCompare")}
        </TurboLink>
      </div>
    </Section>
  );
};
