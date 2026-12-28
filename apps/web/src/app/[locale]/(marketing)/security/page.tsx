import { CollectionType } from "@workspace/cms";
import { Icons } from "@workspace/ui-web/icons";
import { Table } from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { getContentLocales } from "~/lib/content-locales";
import { getLocale, getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  Section,
  SectionBadge,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";
import {
  SECURITY_CONTROLS,
  SUB_PROCESSORS,
} from "~/modules/marketing/security/controls";

import type { ComponentType, SVGProps } from "react";

export const generateMetadata = getMetadata({
  title: "marketing:security.label",
  description: "marketing:security.description",
  canonical: pathsConfig.marketing.security,
});

type ControlKey = (typeof SECURITY_CONTROLS)[number]["key"];

const ICONS: Record<ControlKey, ComponentType<SVGProps<SVGSVGElement>>> = {
  isolation: Icons.Building,
  roles: Icons.UsersRound,
  twoFactor: Icons.Lock,
  audit: Icons.FileText,
  export: Icons.Download,
  deletion: Icons.Trash,
  secrets: Icons.Key,
};

const linkClassName = "text-primary font-medium underline underline-offset-4";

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
    <Section>
      <SectionHeader>
        <SectionBadge>{t("security.label")}</SectionBadge>
        <SectionTitle as="h1">{t("security.title")}</SectionTitle>
        <SectionDescription>{t("security.description")}</SectionDescription>
        <div className="flex flex-wrap justify-center gap-x-6">
          <a
            href="#security-controls"
            className="text-primary inline-flex min-h-11 items-center underline"
          >
            {t("security.controlsTitle")}
          </a>
          <a
            href="#security-providers"
            className="text-primary inline-flex min-h-11 items-center underline"
          >
            {t("security.subProcessors.title")}
          </a>
        </div>
      </SectionHeader>

      <section
        aria-labelledby="security-controls"
        className="flex w-full max-w-5xl flex-col gap-6"
      >
        <h2
          id="security-controls"
          tabIndex={-1}
          className="font-heading text-2xl font-semibold"
        >
          {t("security.controlsTitle")}
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {SECURITY_CONTROLS.map(({ key }) => {
            const Icon = ICONS[key];
            return (
              <li
                key={key}
                className="bg-background flex flex-col gap-3 rounded-2xl border p-6 sm:p-7"
              >
                <span className="flex size-10 items-center justify-center rounded-lg border text-(--brand-highlight)">
                  <Icon aria-hidden className="size-5" />
                </span>
                <h3 className="font-heading text-lg font-semibold">
                  {t(`security.controls.${key}.title`)}
                </h3>
                <p className="text-muted-foreground text-sm text-pretty">
                  {t(`security.controls.${key}.body`)}
                </p>
              </li>
            );
          })}
        </ul>
      </section>

      <section
        aria-labelledby="security-sub-processors"
        className="flex w-full max-w-5xl flex-col gap-4"
      >
        <h2
          id="security-sub-processors"
          className="font-heading text-2xl font-semibold"
        >
          <span id="security-providers">
            {t("security.subProcessors.title")}
          </span>
        </h2>
        <p className="text-muted-foreground">
          {t("security.subProcessors.description")}
        </p>
        {SUB_PROCESSORS.length ? (
          <div className="overflow-hidden rounded-2xl border">
            <Table className="text-start">
              <caption className="sr-only">
                {t("security.subProcessors.title")}
              </caption>
              <thead className="bg-muted/50">
                <tr>
                  <th scope="col" className="p-4 text-start font-semibold">
                    {t("security.subProcessors.name")}
                  </th>
                  <th scope="col" className="p-4 text-start font-semibold">
                    {t("security.subProcessors.purpose")}
                  </th>
                  <th scope="col" className="p-4 text-start font-semibold">
                    {t("security.subProcessors.location")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {SUB_PROCESSORS.map((processor) => (
                  <tr key={processor.name} className="border-t">
                    <td className="p-4 font-medium">{processor.name}</td>
                    <td className="text-muted-foreground p-4">
                      {locale === "en"
                        ? processor.purpose.en
                        : processor.purpose.ar}
                    </td>
                    <td className="text-muted-foreground p-4">
                      {processor.location}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        ) : (
          <p className="text-muted-foreground flex items-start gap-2 rounded-2xl border p-6 text-sm text-pretty">
            <Icons.Info aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              {t("security.subProcessors.empty")}{" "}
              <TurboLink
                href={pathsConfig.marketing.legal(
                  hasProvidersPage ? providersSlug : "beta-agreement",
                )}
                className={linkClassName}
              >
                {hasProvidersPage
                  ? t("security.subProcessors.link")
                  : t("common:legal.betaAgreement")}
              </TurboLink>
            </span>
          </p>
        )}
      </section>

      <p className="text-muted-foreground w-full max-w-5xl">
        {t("security.contact.text")}{" "}
        <TurboLink
          href={pathsConfig.marketing.contact}
          className={linkClassName}
        >
          {t("security.contact.link")}
        </TurboLink>
      </p>
    </Section>
  );
}
