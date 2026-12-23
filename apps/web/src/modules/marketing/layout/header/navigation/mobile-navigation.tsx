import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui-web/sheet";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import { Hamburger } from "./hamburger";
import { Navigation } from "./navigation";

import type { NavigationProps } from "./types";
import type { Session } from "~/lib/auth/client";

export const MobileNavigation = ({
  links,
  initialSession,
}: NavigationProps & {
  initialSession: Session | null;
}) => {
  const { t } = useTranslation(["common", "marketing"]);
  const [open, setOpen] = useState(false);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        render={(props, state) => (
          <Hamburger open={state.open} className="lg:hidden" {...props} />
        )}
      />
      <SheetContent
        side="top"
        showCloseButton={false}
        className="z-30 max-h-[calc(100dvh-3.5rem)] rounded-b-md px-[1.7rem] pb-6 data-[side=top]:top-14 sm:px-8"
        overlay={{ className: "top-14 z-30" }}
      >
        <SheetTitle className="sr-only">{t("a11y.mainNav")}</SheetTitle>
        <Navigation links={links} onNavigate={() => setOpen(false)} />

        <div className="flex w-full flex-col gap-2">
          {initialSession?.session ? null : (
            <TurboLink
              href={pathsConfig.auth.login}
              className={buttonVariants({ variant: "outline" })}
              onClick={() => setOpen(false)}
            >
              {t("marketing:nav.signIn")}
            </TurboLink>
          )}
          <CtaButton
            initialSession={initialSession}
            onClick={() => setOpen(false)}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
};
