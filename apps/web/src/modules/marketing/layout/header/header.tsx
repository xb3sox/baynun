"use client";

import { useParams, usePathname } from "next/navigation";

import {
  getPathname,
  Locale,
  LocaleLabel,
  useTranslation,
} from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { Logo } from "~/modules/common/wordmark";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import { MobileNavigation } from "./navigation/mobile-navigation";
import { Navigation } from "./navigation/navigation";

import type { Session } from "~/lib/auth/client";

const links = [
  { label: "marketing:nav.how", href: `${pathsConfig.index}#how` },
  { label: "marketing:nav.pricing", href: pathsConfig.marketing.pricing },
  { label: "marketing:nav.faq", href: `${pathsConfig.index}#faq` },
  { label: "marketing:contact.label", href: pathsConfig.marketing.contact },
] as const;

export const Header = ({
  initialSession,
}: {
  initialSession: Session | null;
}) => {
  const { t } = useTranslation(["common", "marketing"]);
  return (
    <header className="bg-background sticky inset-0 top-(--banner-height,0px) z-40 w-full">
      <div className="mx-auto flex h-16 w-full max-w-330 items-center gap-2 px-5 max-[24rem]:gap-1 max-[24rem]:px-3 max-[22.5rem]:px-2 sm:px-10 lg:h-19 lg:gap-10">
        <TurboLink
          href={pathsConfig.index}
          className="flex min-h-11 shrink-0 items-center"
        >
          <Logo name={t("common:wordmark")} />
        </TurboLink>

        <Navigation links={links} />

        <div className="group/actions ms-auto flex items-center justify-center gap-1">
          <LanguageLink />
          {initialSession?.session ? null : (
            <TurboLink
              href={pathsConfig.auth.login}
              className={buttonVariants({
                variant: "ghost",
                className: "h-11 max-lg:hidden",
              })}
            >
              {t("marketing:nav.signIn")}
            </TurboLink>
          )}
          {/* The short label where space is tight (BRAND §1.2). Below 360 px,
              and below 432 px in English, where the words are longer, the
              opening's own button, right under the header, does the job. */}
          <CtaButton
            className={buttonVariants({
              className:
                "h-11 max-[24rem]:px-3 max-[27rem]:[&:lang(en)]:hidden max-[22.5rem]:hidden lg:hidden",
            })}
            initialSession={initialSession}
            label={t("marketing:landing.final.cta")}
          />
          <CtaButton
            className={buttonVariants({
              className: "ms-2 h-11 max-lg:hidden",
            })}
            initialSession={initialSession}
          />
          <MobileNavigation links={links} initialSession={initialSession} />
        </div>
      </div>
    </header>
  );
};

const LanguageLink = () => {
  const { locale } = useParams<{ locale: Locale }>();
  const path = usePathname();
  const target = locale === Locale.AR ? Locale.EN : Locale.AR;

  return (
    <a
      href={getPathname({ locale: target, path })}
      hrefLang={target}
      lang={target}
      dir="auto"
      onClick={keepLocation}
      onAuxClick={keepLocation}
      className={buttonVariants({
        variant: "ghost",
        className: "h-11 max-sm:px-2 sm:px-3",
      })}
    >
      <Icons.Globe2 aria-hidden className="hidden size-4 sm:block" />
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
