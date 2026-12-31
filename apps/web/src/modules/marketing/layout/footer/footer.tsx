import { CollectionType, getContentItems } from "@workspace/cms";
import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import { Logo } from "~/modules/common/wordmark";
import { getPosts } from "~/modules/marketing/blog/posts";
import { getCompanyIdentity } from "~/modules/marketing/layout/footer/company";
import { FooterNavigation } from "~/modules/marketing/layout/footer/navigation";

import env from "../../../../../env.config";
import styles from "../site.module.css";

export const Footer = async () => {
  const { t } = await getTranslation({
    ns: ["common", "marketing", "billing"],
  });
  const locale = await getLocale();
  const company = getCompanyIdentity(env, locale);
  const publishedLegal = getContentItems({
    collection: CollectionType.LEGAL,
    locale,
  }).items.map(({ slug }) => slug);
  const identifiers = [
    { key: "cr", value: company.crNumber },
    { key: "vat", value: company.vatNumber },
  ] as const;

  return (
    <footer className={cn(styles.site, styles.foot)}>
      <div className={styles.frame}>
        <div className={styles.about}>
          <TurboLink href={pathsConfig.index} className={styles.logo}>
            <Logo name={t("common:wordmark")} />
          </TurboLink>
          <p>{t("landing.footer.tagline")}</p>
          <div className={styles.company}>
            <span data-volatile>
              {/* oxlint-disable-next-line i18next/no-literal-string */}
              &copy; {new Date().getFullYear()} {t("common:wordmark")}.{" "}
              {t("legal.copyright")}.
            </span>
            <dl aria-label={t("landing.footer.company.label")}>
              {company.legalName && (
                <div>
                  <dt className="sr-only">
                    {t("landing.footer.company.label")}
                  </dt>
                  <dd>
                    <bdi>{company.legalName}</bdi>
                  </dd>
                </div>
              )}
              {identifiers.map(
                ({ key, value }) =>
                  value && (
                    <div key={key}>
                      <dt>{t(`landing.footer.company.${key}`)}</dt>
                      <dd>
                        <bdi dir="ltr" className="tabular-nums">
                          {value}
                        </bdi>
                      </dd>
                    </div>
                  ),
              )}
              {company.address && (
                <div>
                  <dt>{t("landing.footer.company.address")}</dt>
                  <dd>
                    <bdi>{company.address}</bdi>
                  </dd>
                </div>
              )}
              {company.supportEmail && (
                <div>
                  <dt>{t("landing.footer.company.support")}</dt>
                  <dd>
                    <a href={`mailto:${company.supportEmail}`}>
                      <bdi dir="ltr">{company.supportEmail}</bdi>
                    </a>
                  </dd>
                </div>
              )}
            </dl>
          </div>
        </div>
        <FooterNavigation
          publishedLegal={publishedLegal}
          hasPosts={getPosts(locale).length > 0}
        />
      </div>
    </footer>
  );
};
