"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";

import { FormError } from "~/modules/auth/form/parts";
import { auth } from "~/modules/auth/lib/api";
import { useEmailSend } from "~/modules/auth/lib/use-email-send";

interface VerifyEmailProps {
  readonly email: string;
  /** Where the emailed link comes back to: this demo. */
  readonly callbackURL: string;
}

/** A claim needs a confirmed email: send its link from here. */
export const VerifyEmail = ({ email, callbackURL }: VerifyEmailProps) => {
  const { t } = useTranslation(["marketing", "auth"]);
  const [isSent, setIsSent] = useState(false);
  const { send, isPending, problem, wait } = useEmailSend(
    auth.mutations.email.sendVerification,
    (address) => ({ email: address, callbackURL }),
    () => setIsSent(true),
  );
  const seconds = wait.secondsFor(email);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{t("marketing:demo.claim.verify")}</p>
      <FormError message={problem?.message} />
      <Button
        variant={isSent ? "outline" : "default"}
        disabled={isPending || seconds > 0}
        onClick={() => send(email)}
      >
        {isPending ? <Spinner /> : null}
        {seconds > 0
          ? t("auth:inbox.wait", { seconds })
          : t("auth:inbox.resend")}
      </Button>
      <p role="status" className="text-muted-foreground text-xs empty:hidden">
        {isSent ? (
          <>
            {t("auth:inbox.sentTo")}{" "}
            <bdi dir="ltr" className="wrap-anywhere">
              {email}
            </bdi>
          </>
        ) : null}
      </p>
    </div>
  );
};
