"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants, Button } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { CheckInbox } from "~/modules/auth/form/check-inbox";
import { FormError } from "~/modules/auth/form/parts";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { auth } from "~/modules/auth/lib/api";
import { useEmailSend } from "~/modules/auth/lib/use-email-send";
import { TurboLink } from "~/modules/common/turbo-link";

/** A guest account cannot own a workspace. */
export function GuestNotice() {
  const { t } = useTranslation("dashboard");
  return (
    <AuthCard>
      <FocusCardHeader
        title={t("setup.guest.title")}
        description={t("setup.guest.description")}
      />
      <TurboLink
        href={`${pathsConfig.auth.register}?redirectTo=${encodeURIComponent(pathsConfig.setup.index)}`}
        className={buttonVariants()}
      >
        {t("setup.guest.action")}
      </TurboLink>
    </AuthCard>
  );
}

/** The server creates nothing until the email is confirmed. */
export function VerifyNotice({ email }: { readonly email: string }) {
  const { t } = useTranslation(["dashboard", "auth"]);
  const [isSent, setIsSent] = useState(false);
  const verification = useEmailSend(
    auth.mutations.email.sendVerification,
    (address) => ({ email: address, callbackURL: pathsConfig.setup.index }),
    () => setIsSent(true),
  );

  return (
    <AuthCard>
      {isSent ? (
        <CheckInbox
          title={t("auth:register.success.title")}
          sentTo={t("auth:inbox.sentTo")}
          next={t("auth:register.success.description")}
          email={email}
          send={verification}
        />
      ) : (
        <>
          <FocusCardHeader
            title={t("setup.verify.title")}
            description={
              <>
                {t("setup.verify.body")}{" "}
                <bdi
                  dir="ltr"
                  className="text-foreground font-medium wrap-anywhere"
                >
                  {email}
                </bdi>
              </>
            }
          />
          <div className="flex flex-col gap-3">
            <FormError message={verification.problem?.message} />
            <Button
              disabled={verification.isPending}
              onClick={() => verification.send(email)}
            >
              {verification.isPending && <Spinner aria-hidden />}
              {t("setup.verify.send")}
            </Button>
          </div>
        </>
      )}
    </AuthCard>
  );
}
