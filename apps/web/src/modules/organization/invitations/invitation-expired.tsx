import { buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { TurboLink } from "~/modules/common/turbo-link";

import type { InvitationStatus } from "./lib/status";

interface InvitationExpiredProps {
  readonly isSignedIn: boolean;
  /** Known only for a signed link; without it the card gives no reason. */
  readonly status?: InvitationStatus;
  /** The sign-in page, with the way back to the invitation. */
  readonly loginHref?: string;
}

/** An invitation with nothing left to accept, and what to do instead. */
export const InvitationExpired = async ({
  isSignedIn,
  status = "unknown",
  loginHref = pathsConfig.auth.login,
}: InvitationExpiredProps) => {
  const { t } = await getTranslation({ ns: ["organization", "auth"] });

  const { title, description } = (() => {
    switch (status) {
      case "expired":
      case "canceled":
      case "account":
        return {
          title: t(`invitations.ended.${status}.title`),
          description: t(`invitations.ended.${status}.description`),
        };
      case "used":
        return {
          title: t("invitations.ended.used.title"),
          description: isSignedIn
            ? t("invitations.ended.used.signedIn")
            : t("invitations.ended.used.description"),
        };
      default:
        return {
          title: t("invitations.expired.title"),
          description: t("invitations.expired.description"),
        };
    }
  })();

  return (
    <AuthCard>
      <FocusCardHeader
        icon={
          status === "used" || status === "account" ? (
            <Icons.Info />
          ) : (
            <Icons.TriangleAlert />
          )
        }
        title={title}
        description={description}
      />
      <TurboLink
        href={isSignedIn ? pathsConfig.dashboard.user.index : loginHref}
        className={buttonVariants({ variant: "outline" })}
      >
        {isSignedIn ? t("invitations.expired.cta") : t("auth:goToLogin")}
      </TurboLink>
    </AuthCard>
  );
};
