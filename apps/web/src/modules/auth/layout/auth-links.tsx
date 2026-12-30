"use client";

import { useSearchParams } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

const QUIET_LINK =
  "text-muted-foreground hover:text-foreground focus-visible:outline-ring inline-flex min-h-6 cursor-pointer items-center justify-center gap-2 rounded-sm text-center text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 max-md:min-h-11";

/** A second way on, under the main button: never competes with it. */
export const QuietButton = ({
  className,
  ...props
}: React.ComponentProps<"button">) => (
  <button
    type="button"
    className={cn(QUIET_LINK, "self-center disabled:opacity-50", className)}
    {...props}
  />
);

export const QuietLink = ({
  className,
  ...props
}: React.ComponentProps<typeof TurboLink>) => (
  <TurboLink className={cn(QUIET_LINK, "self-center", className)} {...props} />
);

/** "New here? Create an account", under a card. Keeps the page's query. */
const FooterLink = ({
  lead,
  href,
  children,
}: {
  readonly lead: string;
  readonly href: string;
  readonly children: React.ReactNode;
}) => {
  const searchParams = useSearchParams();

  return (
    <p className="text-muted-foreground flex flex-wrap items-center justify-center gap-x-1.5 text-sm">
      {lead}
      <TurboLink
        href={
          searchParams.size > 0 ? `${href}?${searchParams.toString()}` : href
        }
        className="text-foreground focus-visible:outline-ring inline-flex min-h-6 items-center rounded-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 max-md:min-h-11"
      >
        {children}
      </TurboLink>
    </p>
  );
};

export const RegisterCta = () => {
  const { t } = useTranslation("auth");
  return (
    <FooterLink lead={t("login.noAccount")} href={pathsConfig.auth.register}>
      {t("login.createAccount")}
    </FooterLink>
  );
};

export const LoginCta = () => {
  const { t } = useTranslation("auth");
  return (
    <FooterLink
      lead={t("register.alreadyHaveAccount")}
      href={pathsConfig.auth.login}
    >
      {t("login.cta")}
    </FooterLink>
  );
};
