"use client";

import { useMutation } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";

import { authClient } from "~/lib/auth/client";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";

import { QuietButton } from "../layout/auth-links";
import { AFTER_SIGN_IN } from "../lib/after-sign-in";
import { auth } from "../lib/api";

interface AnonymousLoginProps {
  readonly redirectTo?: string;
}

export const AnonymousLogin = ({
  redirectTo = AFTER_SIGN_IN,
}: AnonymousLoginProps) => {
  const router = useLocaleRouter();
  const { t } = useTranslation("auth");
  const { data: session } = authClient.useSession();

  const signIn = useMutation({
    ...auth.mutations.signIn.anonymous,
    onSuccess: () => {
      router.replace(redirectTo);
    },
  });

  const handleClick = () => {
    if (session?.user?.isAnonymous) {
      router.replace(redirectTo);
      return;
    }

    signIn.mutate(undefined);
  };

  return (
    <QuietButton disabled={signIn.isPending} onClick={handleClick}>
      {signIn.isPending ? (
        <Spinner />
      ) : (
        <Icons.UserRound aria-hidden className="size-4" />
      )}
      {t("login.anonymous.cta")}
    </QuietButton>
  );
};
