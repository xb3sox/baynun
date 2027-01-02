import { buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { TurboLink } from "~/modules/common/turbo-link";

interface InvitationExpiredProps {
  readonly isSignedIn: boolean;
}

export const InvitationExpired = async ({
  isSignedIn,
}: InvitationExpiredProps) => {
  const { t } = await getTranslation({ ns: ["organization", "auth"] });

  return (
    <AuthCard>
      <FocusCardHeader
        icon={<Icons.TriangleAlert />}
        title={t("invitations.expired.title")}
        description={t("invitations.expired.description")}
      />
      <TurboLink
        href={
          isSignedIn ? pathsConfig.dashboard.user.index : pathsConfig.auth.login
        }
        className={buttonVariants({ variant: "outline" })}
      >
        {isSignedIn ? t("invitations.expired.cta") : t("auth:goToLogin")}
      </TurboLink>
    </AuthCard>
  );
};
