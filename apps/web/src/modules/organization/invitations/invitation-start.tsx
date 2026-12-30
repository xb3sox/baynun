import { Trans } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { TurboLink } from "~/modules/common/turbo-link";

import { InvitedEmail } from "./invited-email";
import { invitationSignInParams } from "./lib/sign-in-params";

interface InvitationStartProps {
  readonly invitationId: string;
  readonly email?: string;
  readonly inviteToken?: string;
}

/**
 * An invitation opened while signed out. Nothing is looked up: the card is the
 * same for every link, so it never tells a stranger who is invited.
 */
export const InvitationStart = async ({
  invitationId,
  email,
  inviteToken,
}: InvitationStartProps) => {
  const { t, i18n } = await getTranslation({ ns: ["organization"] });
  const params = invitationSignInParams({ invitationId, email, inviteToken });

  return (
    <AuthCard>
      <FocusCardHeader
        title={t("invitations.disclaimer.title")}
        description={
          email ? (
            <Trans
              i18n={i18n}
              i18nKey="invitations.start.useEmail"
              ns="organization"
              values={{ email }}
              components={{ email: <InvitedEmail /> }}
            />
          ) : (
            t("invitations.disclaimer.description")
          )
        }
      />
      <div className="flex flex-col gap-2">
        <TurboLink
          href={`${pathsConfig.auth.register}?${params}`}
          className={buttonVariants()}
        >
          {t("invitations.start.create")}
        </TurboLink>
        <TurboLink
          href={`${pathsConfig.auth.login}?${params}`}
          className={buttonVariants({ variant: "outline" })}
        >
          {t("invitations.start.signIn")}
        </TurboLink>
      </div>
    </AuthCard>
  );
};
