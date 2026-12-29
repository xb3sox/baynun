"use client";

import { ConsentDialogLink } from "@c15t/nextjs";

import { useTranslation } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

const links = [
  {
    label: "marketing:landing.footer.product",
    items: [
      { title: "marketing:nav.how", href: `${pathsConfig.index}#how` },
      { title: "marketing:nav.pricing", href: pathsConfig.marketing.pricing },
      { title: "marketing:nav.faq", href: `${pathsConfig.index}#faq` },
      { title: "docs.label", href: pathsConfig.marketing.docs.index },
      {
        title: "marketing:changelog.label",
        href: pathsConfig.marketing.changelog.index,
      },
      {
        title: "marketing:security.label",
        href: pathsConfig.marketing.security,
      },
      {
        title: "marketing:contact.label",
        href: pathsConfig.marketing.contact,
      },
    ],
  },
  {
    label: "marketing:landing.footer.account",
    items: [
      { title: "marketing:nav.signIn", href: pathsConfig.auth.login },
      { title: "marketing:nav.signUp", href: pathsConfig.auth.register },
    ],
  },
] as const;

/** A legal page is listed only while it is published. */
const LEGAL_PAGES = [
  { title: "legal.betaAgreement", slug: "beta-agreement" },
  { title: "legal.privacy", slug: "privacy-policy" },
  { title: "legal.terms", slug: "terms-and-conditions" },
  { title: "legal.cookiePolicy", slug: "cookie-policy" },
  { title: "legal.refund", slug: "refund-policy" },
  { title: "legal.dpa", slug: "data-processing-agreement" },
  { title: "legal.subProcessors", slug: "sub-processors" },
] as const;

interface LegalLink {
  title: (typeof LEGAL_PAGES)[number]["title"] | "privacy";
  href: string;
}

const getLegalColumn = (published: readonly string[]) => {
  const pages: LegalLink[] = LEGAL_PAGES.filter(({ slug }) =>
    published.includes(slug),
  ).map(({ title, slug }) => ({
    title,
    href: pathsConfig.marketing.legal(slug),
  }));
  // The help page stands in for the privacy policy until that is published.
  if (!published.includes("privacy-policy")) {
    pages.push({
      title: "privacy",
      href: pathsConfig.marketing.docs.article("privacy-and-data"),
    });
  }

  return {
    label: "legal.label" as const,
    items: [
      ...pages,
      { title: "legal.cookies" as const, component: ConsentDialogLink },
    ],
  };
};

export const FooterNavigation = ({
  publishedLegal,
}: {
  publishedLegal: readonly string[];
}) => {
  const { t } = useTranslation(["common", "marketing"]);

  return (
    <div className="grid w-full max-w-2xl grid-cols-2 gap-8 sm:grid-cols-3">
      {[...links, getLegalColumn(publishedLegal)].map((link) => (
        <nav
          key={link.label}
          aria-label={t(link.label)}
          className="flex flex-col gap-2"
        >
          <h2 className="text-foreground text-sm font-semibold">
            {t(link.label)}
          </h2>
          <ul className="flex flex-col">
            {link.items.map((item) => (
              <li key={item.title} className="text-sm">
                {"component" in item ? (
                  <item.component className="text-muted-foreground hover:text-foreground inline-flex min-h-11 cursor-pointer items-center text-start transition-colors">
                    {t(item.title)}
                  </item.component>
                ) : (
                  <TurboLink
                    href={item.href}
                    className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center transition-colors"
                  >
                    {t(item.title)}
                  </TurboLink>
                )}
              </li>
            ))}
          </ul>
        </nav>
      ))}
    </div>
  );
};
