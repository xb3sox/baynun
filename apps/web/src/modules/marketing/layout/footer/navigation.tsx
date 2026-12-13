"use client";

import { ConsentDialogLink } from "@c15t/nextjs";

import { useTranslation } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

// Only routes that exist. Pricing and blog stay out until they carry real
// content (prices are not announced; there are no posts yet).
const links = [
  {
    label: "marketing:landing.footer.product",
    items: [
      { title: "marketing:nav.how", href: `${pathsConfig.index}#how-it-works` },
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
  {
    label: "legal.label",
    items: [
      {
        title: "legal.privacy",
        href: pathsConfig.marketing.legal("privacy-policy"),
      },
      {
        title: "legal.terms",
        href: pathsConfig.marketing.legal("terms-and-conditions"),
      },
      {
        title: "legal.cookiePolicy",
        href: pathsConfig.marketing.legal("cookie-policy"),
      },
      {
        title: "legal.refund",
        href: pathsConfig.marketing.legal("refund-policy"),
      },
      {
        title: "legal.dpa",
        href: pathsConfig.marketing.legal("data-processing-agreement"),
      },
      {
        title: "legal.subProcessors",
        href: pathsConfig.marketing.legal("sub-processors"),
      },
      {
        title: "legal.cookies",
        component: ConsentDialogLink,
      },
    ],
  },
] as const;

export const FooterNavigation = () => {
  const { t } = useTranslation(["common", "marketing"]);

  return (
    <div className="grid w-full max-w-2xl grid-cols-2 gap-8 sm:grid-cols-3">
      {links.map((link) => (
        <nav
          key={link.label}
          aria-label={t(link.label)}
          className="flex flex-col gap-4"
        >
          <h2 className="text-foreground text-sm font-semibold">
            {t(link.label)}
          </h2>
          <ul className="flex flex-col gap-1">
            {link.items.map((item) => (
              <li key={item.title} className="text-sm">
                {"component" in item ? (
                  <item.component className="text-muted-foreground hover:text-foreground inline-flex min-h-7 cursor-pointer items-center text-start transition-colors">
                    {t(item.title)}
                  </item.component>
                ) : (
                  <TurboLink
                    href={item.href}
                    className="text-muted-foreground hover:text-foreground inline-flex min-h-7 items-center transition-colors"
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
