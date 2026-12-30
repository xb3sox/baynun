import { Trans } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { QuietLink } from "~/modules/auth/layout/auth-links";
import { TurboLink } from "~/modules/common/turbo-link";

import { InvitedEmail } from "./invited-email";
import { invitationSignInParams } from "./lib/sign-in-params";

interface InvitationEmailMismatchProps {
  readonly invitationId: string;
  readonly email: string;
}

export const InvitationEmailMismatch = async ({
  invitationId,
  email,
}: InvitationEmailMismatchProps) => {
  const { t, i18n } = await getTranslation({ ns: ["organization"] });

  return (
    <AuthCard>
      <FocusCardHeader
        title={t("invitations.emailMismatch.title")}
        description={
          <Trans
            i18n={i18n}
            i18nKey="invitations.emailMismatch.description"
            ns="organization"
            values={{ email }}
            components={{ bold: <InvitedEmail /> }}
          />
        }
      />
      <div className="flex flex-col gap-3">
        <TurboLink
          href={`${pathsConfig.auth.login}?${invitationSignInParams({ invitationId, email })}`}
          className={buttonVariants()}
        >
          {t("invitations.emailMismatch.cta")}
        </TurboLink>
        <QuietLink href={pathsConfig.dashboard.user.index}>
          {t("invitations.emailMismatch.skip")}
        </QuietLink>
      </div>
    </AuthCard>
  );
};
