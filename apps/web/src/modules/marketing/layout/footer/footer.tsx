import { appConfig } from "~/config/app";
import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { I18nControls } from "~/modules/common/i18n/controls";
import { TurboLink } from "~/modules/common/turbo-link";
import { Wordmark } from "~/modules/common/wordmark";
import { getCompanyIdentity } from "~/modules/marketing/layout/footer/company";
import { FooterNavigation } from "~/modules/marketing/layout/footer/navigation";
import { StatusIndicator } from "~/modules/marketing/layout/status-indicator";

import env from "../../../../../env.config";

export const Footer = async () => {
  const { t } = await getTranslation({
    ns: ["common", "marketing", "billing"],
  });
  const company = getCompanyIdentity(env, await getLocale());
  const identifiers = [
    { key: "cr", value: company.crNumber },
    { key: "vat", value: company.vatNumber },
  ] as const;

  return (
    <footer className="mt-auto w-full border-t pt-12 pb-8 md:pt-16">
      {/* Padding inside the max width, as in the header, so both share one gutter. */}
      <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="flex w-full flex-col items-start justify-between gap-10 md:gap-16 lg:flex-row lg:gap-24 xl:gap-32">
          <div className="flex max-w-xs flex-col items-start gap-4">
            <TurboLink
              href={pathsConfig.index}
              className="flex min-h-10 shrink-0 items-center"
            >
              <Wordmark name={t("common:wordmark")} />
            </TurboLink>

            <p className="text-muted-foreground text-sm text-pretty">
              {t("landing.footer.tagline")}
            </p>

            <I18nControls />
          </div>

          <FooterNavigation />
        </div>
        <div className="mt-10 border-t pt-6">
          <div className="flex flex-col items-center justify-between gap-4 sm:flex-row">
            <div className="flex flex-col items-center gap-2 sm:items-start">
              <p className="text-muted-foreground text-sm" data-volatile>
                {/* oxlint-disable-next-line i18next/no-literal-string */}
                &copy; {new Date().getFullYear()} {t("common:wordmark")}.{" "}
                {t("legal.copyright")}.
              </p>
              <dl
                aria-label={t("landing.footer.company.label")}
                className="text-muted-foreground flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs sm:justify-start"
              >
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
                      <div key={key} className="flex items-center gap-1">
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
                  <div className="flex items-center gap-1">
                    <dt>{t("landing.footer.company.address")}</dt>
                    <dd>
                      <bdi>{company.address}</bdi>
                    </dd>
                  </div>
                )}
                {company.supportEmail && (
                  <div className="flex items-center gap-1">
                    <dt>{t("landing.footer.company.support")}</dt>
                    <dd>
                      <a
                        href={`mailto:${company.supportEmail}`}
                        className="hover:text-foreground inline-flex min-h-6 items-center underline underline-offset-2"
                      >
                        <bdi dir="ltr">{company.supportEmail}</bdi>
                      </a>
                    </dd>
                  </div>
                )}
              </dl>
              <StatusIndicator />
            </div>

            <div className="flex flex-col items-center gap-1 sm:items-end">
              <p
                className="text-muted-foreground text-xs tabular-nums sm:pe-0.5"
                data-volatile
              >
                <bdi dir="ltr">{appConfig.version}</bdi>
              </p>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
};
