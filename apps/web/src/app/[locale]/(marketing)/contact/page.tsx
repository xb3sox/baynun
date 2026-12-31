import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import { ContactForm } from "~/modules/marketing/contact/contact-form";
import styles from "~/modules/marketing/contact/contact.module.css";
import { getCompanyIdentity } from "~/modules/marketing/layout/footer/company";
import { PageBand, PageHead, SitePage } from "~/modules/marketing/layout/page";
import { SupportWidget } from "~/modules/marketing/support/support-widget";

import env from "../../../../../env.config";

export const generateMetadata = getMetadata({
  title: "marketing:contact.label",
  description: "marketing:contact.description",
  canonical: pathsConfig.marketing.contact,
});

export default async function ContactPage() {
  const [{ t }, locale] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getLocale(),
  ]);
  const { supportEmail } = getCompanyIdentity(env, locale);

  return (
    <SitePage>
      <PageBand aria-labelledby="contact-title" className={styles.contact}>
        <PageHead
          id="contact-title"
          title={t("contact.title")}
          line={t("contact.line")}
        />
        <div className={styles.place}>
          <ContactForm />
        </div>
        <ul className={styles.ways}>
          {supportEmail && (
            <li>
              <a href={`mailto:${supportEmail}`}>
                {t("contact.write")} <bdi dir="ltr">{supportEmail}</bdi>
              </a>
            </li>
          )}
          <li>
            <TurboLink href={pathsConfig.marketing.demo.index}>
              {t("contact.demo")}
              <Arrow />
            </TurboLink>
          </li>
          <li>
            <TurboLink href={pathsConfig.marketing.docs.index}>
              {t("contact.guides")}
              <Arrow />
            </TurboLink>
          </li>
        </ul>
      </PageBand>
      <SupportWidget />
    </SitePage>
  );
}

const Arrow = () => (
  <Icons.ArrowRight aria-hidden className="size-4 rtl:-scale-x-100" />
);
