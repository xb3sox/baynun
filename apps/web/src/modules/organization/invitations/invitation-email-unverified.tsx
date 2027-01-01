"use client";

import { useState } from "react";

import { Trans, useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { CheckInbox } from "~/modules/auth/form/check-inbox";
import { FormError } from "~/modules/auth/form/parts";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { QuietLink } from "~/modules/auth/layout/auth-links";
import { auth } from "~/modules/auth/lib/api";
import { useEmailSend } from "~/modules/auth/lib/use-email-send";

import { InvitedEmail } from "./invited-email";

interface InvitationEmailUnverifiedProps {
  readonly invitationId: string;
  readonly email: string;
}

export const InvitationEmailUnverified = ({
  invitationId,
  email,
}: InvitationEmailUnverifiedProps) => {
  const { t, i18n } = useTranslation(["organization", "auth"]);
  const [isSent, setIsSent] = useState(false);
  const callbackURL = `${pathsConfig.auth.join}?${new URLSearchParams({ invitationId, email })}`;
  const verification = useEmailSend(
    auth.mutations.email.sendVerification,
    (address) => ({ email: address, callbackURL }),
    () => setIsSent(true),
  );

  const skip = (
    <QuietLink href={pathsConfig.dashboard.user.index}>
      {t("invitations.emailUnverified.skip")}
    </QuietLink>
  );

  if (isSent) {
    return (
      <AuthCard footer={skip}>
        <CheckInbox
          title={t("auth:register.success.title")}
          sentTo={t("auth:inbox.sentTo")}
          next={t("invitations.emailUnverified.sent")}
          email={email}
          send={verification}
        />
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <FocusCardHeader
        title={t("invitations.emailUnverified.title")}
        description={
          <Trans
            i18n={i18n}
            i18nKey="invitations.emailUnverified.description"
            ns="organization"
            values={{ email }}
            components={{ bold: <InvitedEmail /> }}
          />
        }
      />
      <div className="flex flex-col gap-3">
        <FormError message={verification.problem?.message} />
        <Button
          disabled={verification.isPending}
          onClick={() => verification.send(email)}
        >
          {verification.isPending ? <Spinner /> : null}
          {t("invitations.emailUnverified.cta")}
        </Button>
        {skip}
      </div>
    </AuthCard>
  );
};
