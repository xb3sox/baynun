"use client";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { ThemeControls } from "~/modules/common/theme";
import { TurboLink } from "~/modules/common/turbo-link";
import { Wordmark } from "~/modules/common/wordmark";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import { MobileNavigation } from "./navigation/mobile-navigation";
import { Navigation } from "./navigation/navigation";

import type { Session } from "~/lib/auth/client";

const links = [
  { label: "marketing:nav.how", href: `${pathsConfig.index}#how-it-works` },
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
    <header className="bg-background/80 sticky inset-0 top-(--banner-height,0px) z-40 w-full py-3 backdrop-blur-sm">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <TurboLink
          href={pathsConfig.index}
          className="flex shrink-0 items-center gap-3"
        >
          <Icons.Logo aria-hidden className="text-primary h-8" />
          <Wordmark name={t("common:wordmark")} />
        </TurboLink>

        <Navigation links={links} />

        <div className="flex items-center justify-center lg:gap-2">
          <ThemeControls />
          {initialSession?.session ? null : (
            <TurboLink
              href={pathsConfig.auth.login}
              className={buttonVariants({
                variant: "ghost",
                className: "hidden lg:inline-flex",
              })}
            >
              {t("marketing:nav.signIn")}
            </TurboLink>
          )}
          <CtaButton
            className="hidden lg:inline-flex"
            initialSession={initialSession}
          />
          <MobileNavigation links={links} initialSession={initialSession} />
        </div>
      </div>
    </header>
  );
};
