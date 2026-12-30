"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";

import { pathsConfig } from "~/config/paths";

import { AuthCard } from "../../layout/auth-card";
import { QuietLink } from "../../layout/auth-links";
import { auth } from "../../lib/api";
import { useEmailSend } from "../../lib/use-email-send";
import { CheckInbox } from "../check-inbox";
import { EmailForm } from "../email-form";

export const ForgotPassword = () => {
  const { t } = useTranslation("auth");
  const [email, setEmail] = useState("");
  const [isSent, setIsSent] = useState(false);
  const reset = useEmailSend(
    auth.mutations.password.forget,
    (address) => ({
      email: address,
      redirectTo: pathsConfig.auth.updatePassword,
    }),
    (address) => {
      setEmail(address);
      setIsSent(true);
    },
  );

  return (
    <AuthCard
      key={isSent ? "sent" : "form"}
      isBack={Boolean(email) && !isSent}
      footer={
        <QuietLink href={pathsConfig.auth.login}>
          {t("account.password.forgot.back")}
        </QuietLink>
      }
    >
      {isSent ? (
        <CheckInbox
          title={t("login.magicLink.success.title")}
          sentTo={t("inbox.resetSentTo")}
          next={t("inbox.resetNext")}
          email={email}
          send={reset}
          onChangeEmail={() => setIsSent(false)}
        />
      ) : (
        <>
          <FocusCardHeader
            title={t("account.password.forgot.header.title")}
            description={t("account.password.forgot.header.description")}
          />
          <EmailForm id="forgot-password" email={email} send={reset}>
            {t("account.password.forgot.cta")}
          </EmailForm>
        </>
      )}
    </AuthCard>
  );
};
