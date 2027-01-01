"use client";

import { useParams, usePathname } from "next/navigation";

import {
  getPathname,
  Locale,
  LocaleLabel,
  useTranslation,
} from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { Logo } from "~/modules/common/wordmark";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import styles from "../site.module.css";
import { MobileNavigation } from "./navigation/mobile-navigation";
import { Navigation } from "./navigation/navigation";

import type { Session } from "~/lib/auth/client";

/** On the home page "Pricing" leads to its own scene, elsewhere to the page. */
const getLinks = (isHome: boolean) =>
  [
    { label: "marketing:nav.how", href: `${pathsConfig.index}#how` },
    {
      label: "marketing:nav.pricing",
      href: isHome
        ? `${pathsConfig.index}#pricing`
        : pathsConfig.marketing.pricing,
    },
    { label: "marketing:nav.faq", href: `${pathsConfig.index}#faq` },
    { label: "marketing:contact.label", href: pathsConfig.marketing.contact },
  ] as const;

export const Header = ({
  initialSession,
}: {
  initialSession: Session | null;
}) => {
  const { t } = useTranslation(["common", "marketing"]);
  const { locale } = useParams<{ locale: Locale }>();
  const links = getLinks(
    usePathname() === getPathname({ locale, path: pathsConfig.index }),
  );

  return (
    <header className={cn(styles.site, styles.bar)}>
      <div className={styles.frame}>
        <TurboLink href={pathsConfig.index} className={styles.logo}>
          <Logo name={t("common:wordmark")} />
        </TurboLink>

        <Navigation links={links} className={styles.links} />

        <div className={styles.end}>
          <LanguageLink className={styles.quiet} />
          {initialSession?.session ? null : (
            <TurboLink href={pathsConfig.auth.login} className={styles.quiet}>
              {t("marketing:nav.signIn")}
            </TurboLink>
          )}
          <CtaButton
            className={styles.btn}
            initialSession={initialSession}
            label={t("marketing:landing.final.cta")}
          />
          <MobileNavigation
            links={links}
            initialSession={initialSession}
            language={<LanguageLink />}
          />
        </div>
      </div>
    </header>
  );
};

const LanguageLink = ({ className }: { className?: string }) => {
  const { locale } = useParams<{ locale: Locale }>();
  const path = usePathname();
  const target = locale === Locale.AR ? Locale.EN : Locale.AR;

  return (
    <a
      href={getPathname({ locale: target, path })}
      hrefLang={target}
      lang={target}
      onClick={keepLocation}
      onAuxClick={keepLocation}
      className={className}
    >
      {LocaleLabel[target]}
    </a>
  );
};

// A normal navigation lets the proxy set the language cookie on arrival.
// Read the live URL at activation: hash-only links don't rerender the header.
const keepLocation = (event: React.MouseEvent<HTMLAnchorElement>) => {
  event.currentTarget.search = window.location.search;
  event.currentTarget.hash = window.location.hash;
};
