import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import { ContactForm } from "~/modules/marketing/contact/contact-form";
import { getCompanyIdentity } from "~/modules/marketing/layout/footer/company";
import {
  Section,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";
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
    <Section className="items-stretch">
      <div className="mx-auto grid w-full max-w-5xl gap-10 lg:grid-cols-2 lg:gap-16">
        <SectionHeader className="mx-0 items-start text-start">
          <SectionTitle as="h1" className="mt-0">
            {t("contact.title")}
          </SectionTitle>
          <SectionDescription className="max-w-[50ch] text-pretty">
            {t("contact.description")}
          </SectionDescription>
          <div className="flex flex-wrap gap-x-5">
            <TurboLink
              className="text-primary inline-flex min-h-11 items-center underline"
              href={pathsConfig.marketing.demo.index}
            >
              {t("contact.demo")}
            </TurboLink>
            <TurboLink
              className="text-primary inline-flex min-h-11 items-center underline"
              href={pathsConfig.marketing.docs.index}
            >
              {t("contact.guides")}
            </TurboLink>
          </div>
          {supportEmail && (
            <p className="text-muted-foreground mt-4 text-sm">
              {t("contact.emailUs")}{" "}
              <a
                href={`mailto:${supportEmail}`}
                dir="ltr"
                className="text-primary font-medium underline-offset-4 hover:underline"
              >
                {supportEmail}
              </a>
            </p>
          )}
        </SectionHeader>
        <ContactForm />
      </div>
      <SupportWidget />
    </Section>
  );
}
