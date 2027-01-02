import { localize } from "@workspace/cms";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@workspace/ui-web/breadcrumb";

import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { buildComparisonJsonLd, toJsonLdScript } from "~/lib/json-ld";
import { seoOptions } from "~/lib/metadata";
import { toAbsoluteUrl } from "~/lib/seo";
import { TurboLink } from "~/modules/common/turbo-link";
import { CtaButton } from "~/modules/marketing/layout/cta-button";
import {
  PageBand,
  PageOpening,
  PageSplit,
  SitePage,
} from "~/modules/marketing/layout/page";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import reading from "~/modules/marketing/layout/reading.module.css";
import site from "~/modules/marketing/layout/site.module.css";

import styles from "./compare.module.css";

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
    <SitePage className={reading.reader}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(jsonLd) }}
      />
      <PageOpening
        over={
          <Breadcrumb
            aria-label={common("breadcrumbLabel")}
            className={reading.over}
          >
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink render={<TurboLink href={pathsConfig.index} />}>
                  {t("compare.home")}
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator>/</BreadcrumbSeparator>
              <BreadcrumbItem>
                <BreadcrumbPage>
                  {t(
                    kind === "compare"
                      ? "compare.badge"
                      : "compare.alternativesBadge",
                  )}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        }
        // "Arabic-first" stays on one line.
        title={text(page.title).replaceAll("-", "\u2011")}
        line={text(page.description)}
      />

      {kind === "alternatives" && (
        <PageSplit
          titleId="compare-steps"
          title={t("compare.migration.title", { name })}
        >
          <ol className={styles.steps}>
            {comparison.migration.map((step) => (
              <li key={step.en}>{text(step)}</li>
            ))}
          </ol>
        </PageSplit>
      )}

      <PageBand className={styles.facts}>
        <table className={styles.table}>
          <caption>{t("compare.table.caption", { name })}</caption>
          <thead>
            <tr>
              <th scope="col">{t("compare.table.feature")}</th>
              <th scope="col">{t("product.title")}</th>
              <th scope="col">{name}</th>
            </tr>
          </thead>
          <tbody>
            {comparison.rows.map((row) => (
              <tr key={row.id}>
                <th scope="row">{text(row.label)}</th>
                <td>
                  <span className={styles.who}>{t("product.title")}</span>
                  {text(row.baynun)}
                </td>
                <td>
                  <span className={styles.who}>
                    <bdi>{name}</bdi>
                  </span>
                  <p>{text(row.competitor.value)}</p>
                  <p className={styles.source}>
                    <a
                      href={row.competitor.source.url}
                      target="_blank"
                      rel="noopener noreferrer"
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
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className={styles.note}>{t("compare.disclaimer", { name })}</p>
      </PageBand>

      <PageSplit id="faq" titleId="compare-faq" title={t("compare.faqTitle")}>
        <dl className={reading.answers}>
          {faq.map((item) => (
            <div key={item.id}>
              <dt>{item.question}</dt>
              <dd>{item.answer}</dd>
            </div>
          ))}
        </dl>
      </PageSplit>

      <PageBand className={styles.end}>
        <div className={reading.acts}>
          <CtaButton
            data-button
            initialSession={session}
            label={t("landing.final.cta")}
            className={site.btn}
          />
          <TurboLink
            href={pathsConfig.marketing[other](comparison.slug)}
            className={pageStyles.link}
          >
            {kind === "compare"
              ? t("compare.toAlternatives", { name })
              : t("compare.toCompare")}
          </TurboLink>
        </div>
      </PageBand>
    </SitePage>
  );
};
