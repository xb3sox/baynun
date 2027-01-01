import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui-web/sheet";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import styles from "../../site.module.css";
import { Navigation, NavigationLink } from "./navigation";

import type { NavigationProps } from "./types";
import type { Session } from "~/lib/auth/client";

export const MobileNavigation = ({
  links,
  initialSession,
  language,
}: NavigationProps & {
  initialSession: Session | null;
  /** The link to the page in the other language. */
  language: React.ReactNode;
}) => {
  const { t } = useTranslation(["common", "marketing"]);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger className={styles.toggle}>
        <span className="sr-only">
          {open ? t("close") : t("open")} {t("menu")}
        </span>
        <i aria-hidden />
        <i aria-hidden />
      </SheetTrigger>
      <SheetContent
        side="top"
        showCloseButton={false}
        className={cn(styles.site, styles.sheet)}
        overlay={{ className: styles.scrim }}
      >
        <SheetTitle className="sr-only">{t("a11y.mainNav")}</SheetTitle>
        <NavigationLink
          href={`${pathsConfig.index}#try`}
          onNavigate={close}
          data-try
        >
          {t("marketing:nav.try")}
        </NavigationLink>
        <Navigation links={links} onNavigate={close} />
        {initialSession?.session ? null : (
          <TurboLink href={pathsConfig.auth.login} onClick={close}>
            {t("marketing:nav.signIn")}
          </TurboLink>
        )}
        {language}
        <CtaButton
          className={styles.btn}
          initialSession={initialSession}
          label={t("marketing:landing.final.cta")}
          onClick={close}
        />
      </SheetContent>
    </Sheet>
  );
};
