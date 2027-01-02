"use client";

import { ConsentDialogLink } from "@c15t/nextjs";
import { usePathname } from "next/navigation";

import { getPathname, useTranslation } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";
import { ThemeControls } from "~/modules/common/theme";
import { TurboLink } from "~/modules/common/turbo-link";

import styles from "../site.module.css";

const links = [
  {
    label: "marketing:landing.footer.product",
    items: [
      { title: "marketing:nav.how", href: `${pathsConfig.index}#how` },
      { title: "marketing:nav.pricing", href: pathsConfig.marketing.pricing },
      { title: "marketing:nav.try", href: `${pathsConfig.index}#try` },
      {
        title: "marketing:security.label",
        href: pathsConfig.marketing.security,
      },
    ],
  },
  {
    label: "marketing:landing.footer.help",
    items: [
      {
        title: "marketing:landing.footer.helpCenter",
        href: pathsConfig.marketing.docs.index,
      },
      {
        title: "marketing:contact.label",
        href: pathsConfig.marketing.contact,
      },
      { title: "marketing:blog.label", href: pathsConfig.marketing.blog.index },
      {
        title: "marketing:changelog.label",
        href: pathsConfig.marketing.changelog.index,
      },
    ],
  },
] as const;

/** Shorter names, where the column is already called "Legal". */
const SHORT = {
  "legal.terms": "marketing:landing.footer.terms",
  "legal.cookies": "marketing:landing.footer.cookies",
} as const;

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

export const getLegalColumn = (published: readonly string[]) => {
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
  hasPosts,
}: {
  publishedLegal: readonly string[];
  /** An empty blog gets no link. */
  hasPosts: boolean;
}) => {
  const { t, i18n } = useTranslation(["common", "marketing"]);
  const pathname = usePathname();
  const legal = getLegalColumn(publishedLegal);
  /** The page itself, or the list an open article belongs to. */
  const current = (href: string) => {
    const path = getPathname({ locale: i18n.language, path: href });
    if (pathname === path) return "page";
    return pathname.startsWith(`${path}/`) ? "true" : undefined;
  };

  return (
    <>
      {links.map((link) => (
        <Column key={link.label} label={t(link.label)}>
          {link.items
            .filter(
              ({ href }) =>
                hasPosts || href !== pathsConfig.marketing.blog.index,
            )
            .map((item) => (
              <li key={item.title}>
                <TurboLink href={item.href} aria-current={current(item.href)}>
                  {t(item.title)}
                </TurboLink>
              </li>
            ))}
        </Column>
      ))}
      <Column label={t(legal.label)}>
        {legal.items.map((item) => {
          const title = t(
            item.title === "legal.terms" || item.title === "legal.cookies"
              ? SHORT[item.title]
              : item.title,
          );
          return (
            <li key={item.title}>
              {"component" in item ? (
                <item.component>{title}</item.component>
              ) : (
                <TurboLink href={item.href} aria-current={current(item.href)}>
                  {title}
                </TurboLink>
              )}
            </li>
          );
        })}
        <li>
          <ThemeControls
            link={{ label: t("marketing:landing.footer.theme") }}
          />
        </li>
      </Column>
    </>
  );
};

const Column = ({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) => (
  <nav aria-label={label} className={styles.column}>
    <h2>{label}</h2>
    <ul>{children}</ul>
  </nav>
);
