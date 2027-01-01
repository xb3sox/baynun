"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { AuthProvider } from "@workspace/auth";
import { PASSKEY_ERROR_CODES } from "@workspace/auth/client/web";
import { useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";

import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";

import { QuietButton } from "../../layout/auth-links";
import { AFTER_SIGN_IN } from "../../lib/after-sign-in";
import { auth } from "../../lib/api";
import { useLastUsed } from "../../lib/use-last-used";
import { LastUsedBadge } from "../parts";

const METHODS = [AuthProvider.PASSKEY];

interface PasskeyLoginProps {
  readonly redirectTo?: string;
}

export const PasskeyLogin = ({
  redirectTo = AFTER_SIGN_IN,
}: PasskeyLoginProps) => {
  const router = useLocaleRouter();
  const { t } = useTranslation(["auth", "common"]);

  const isLastUsed = useLastUsed(METHODS) !== undefined;

  const queryClient = useQueryClient();

  const { mutate: signInWithPasskey, isPending } = useMutation({
    ...auth.mutations.signIn.passkey,
    onSuccess: () => {
      router.replace(redirectTo);
    },
  });

  const { mutate: signInWithAutoFill } = useMutation({
    ...auth.mutations.signIn.passkey,
    onSuccess: () => {
      router.replace(redirectTo);
    },
    onError: (error, ...args) => {
      if (error.message === PASSKEY_ERROR_CODES.AUTH_CANCELLED.message) {
        return;
      }

      queryClient.getDefaultOptions().mutations?.onError?.(error, ...args);
    },
  });

  useEffect(() => {
    signInWithAutoFill({ autoFill: true });
  }, [signInWithAutoFill]);

  return (
    <div className="flex flex-wrap items-center justify-center gap-x-2">
      <QuietButton
        onClick={() => signInWithPasskey(undefined)}
        disabled={isPending}
      >
        {isPending ? (
          <Spinner className="size-4" />
        ) : (
          <Icons.Key aria-hidden className="size-4" />
        )}
        {t("login.passkey.cta")}
      </QuietButton>
      {isLastUsed && <LastUsedBadge />}
    </div>
  );
};
