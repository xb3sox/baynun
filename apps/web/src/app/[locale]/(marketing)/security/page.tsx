import { CollectionType } from "@workspace/cms";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { getLocale, getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  PageBand,
  PageOpening,
  PageSplit,
  SitePage,
} from "~/modules/marketing/layout/page";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import site from "~/modules/marketing/layout/site.module.css";
import {
  SECURITY_CONTROLS,
  SUB_PROCESSORS,
} from "~/modules/marketing/security/controls";
import styles from "~/modules/marketing/security/security.module.css";

export const generateMetadata = getMetadata({
  title: "marketing:security.label",
  description: "marketing:security.description",
  canonical: pathsConfig.marketing.security,
});

export default async function SecurityPage() {
  const { t } = await getTranslation({ ns: ["marketing", "common"] });
  const locale = await getLocale();
  // The agreement names the providers while the list's own page is a draft.
  const providersSlug = "sub-processors";
  const hasProvidersPage = getContentLocales(
    CollectionType.LEGAL,
    providersSlug,
  ).includes(locale);

  return (
    <SitePage>
      <PageOpening title={t("security.title")} line={t("security.line")}>
        <div className={styles.jumps}>
          <a href="#security-controls" className={pageStyles.link}>
            {t("security.controlsTitle")}
          </a>
          <a href="#security-providers" className={pageStyles.link}>
            {t("security.subProcessors.title")}
          </a>
        </div>
      </PageOpening>

      <PageBand aria-labelledby="security-controls" className={styles.controls}>
        <h2
          id="security-controls"
          tabIndex={-1}
          className={pageStyles.subtitle}
        >
          {t("security.controlsTitle")}
        </h2>
        <dl className={styles.rows}>
          {SECURITY_CONTROLS.map(({ key }) => (
            <div key={key}>
              <dt>{t(`security.controls.${key}.title`)}</dt>
              <dd>{t(`security.controls.${key}.body`)}</dd>
            </div>
          ))}
        </dl>
      </PageBand>

      <PageSplit
        id="security-sub-processors"
        titleId="security-providers"
        title={t("security.subProcessors.title")}
      >
        {SUB_PROCESSORS.length ? (
          <table className={styles.table}>
            <caption className="sr-only">
              {t("security.subProcessors.title")}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t("security.subProcessors.name")}</th>
                <th scope="col">{t("security.subProcessors.purpose")}</th>
                <th scope="col">{t("security.subProcessors.location")}</th>
              </tr>
            </thead>
            <tbody>
              {SUB_PROCESSORS.map((processor) => (
                <tr key={processor.name}>
                  <td>{processor.name}</td>
                  <td>
                    {locale === "en"
                      ? processor.purpose.en
                      : processor.purpose.ar}
                  </td>
                  <td>{processor.location}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className={styles.note}>
            {!hasProvidersPage && t("security.subProcessors.empty")}
            <TurboLink
              href={pathsConfig.marketing.legal(
                hasProvidersPage ? providersSlug : "beta-agreement",
              )}
              className={pageStyles.link}
            >
              {hasProvidersPage
                ? t("security.subProcessors.link")
                : t("common:legal.betaAgreement")}
            </TurboLink>
          </p>
        )}
      </PageSplit>

      <PageSplit titleId="security-contact" title={t("security.contact.text")}>
        <p className={styles.write}>{t("security.contact.line")}</p>
        <TurboLink href={pathsConfig.marketing.contact} className={site.btn}>
          {t("security.contact.link")}
        </TurboLink>
      </PageSplit>
    </SitePage>
  );
}
