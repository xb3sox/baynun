"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { FormError } from "~/modules/auth/form/parts";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { QuietLink } from "~/modules/auth/layout/auth-links";
import { auth } from "~/modules/auth/lib/api";
import { shownInForm } from "~/modules/auth/lib/form-problem";
import { TurboLink } from "~/modules/common/turbo-link";

import { user } from "../lib/api";
import { isEndedLink } from "../lib/problem";
import { DELETE_ACCOUNT_PAGE } from "./paths";

import type { DeleteLinkStatus } from "@workspace/auth/server";

interface DeleteAccountCardProps {
  readonly status: DeleteLinkStatus;
  readonly token?: string;
  /** The signed-in account. */
  readonly email?: string;
}

/**
 * Where the delete email leads. Opening it changes nothing: the signed-in
 * owner presses the button, and the server checks the link and the session.
 */
export const DeleteAccountCard = ({
  status,
  token,
  email,
}: DeleteAccountCardProps) => {
  const { t } = useTranslation("auth");
  const deleteAccount = useMutation({
    ...user.mutations.delete.confirm,
    ...shownInForm,
  });

  // Before the status: the link is used up once the account is gone.
  if (deleteAccount.isSuccess) return <Deleted />;
  if (status === "ended" || isEndedLink(deleteAccount.error)) {
    return <Ended isSignedIn={Boolean(email)} />;
  }
  if (status === "otherAccount") return <OtherAccount />;

  if (status === "signedOut" || !token || !email) {
    const redirectTo = `${DELETE_ACCOUNT_PAGE}?${new URLSearchParams({ token: token ?? "" })}`;
    return (
      <AuthCard>
        <FocusCardHeader
          title={t("account.delete.page.signIn.title")}
          description={t("account.delete.page.signIn.description")}
        />
        <TurboLink
          href={`${pathsConfig.auth.login}?${new URLSearchParams({ redirectTo })}`}
          className={buttonVariants()}
        >
          {t("login.cta")}
        </TurboLink>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <div className="flex flex-col gap-3">
        <FocusCardHeader
          title={t("account.delete.page.title")}
          description={t("account.delete.page.description")}
        />
        <bdi dir="ltr" className="text-sm font-medium wrap-anywhere">
          {email}
        </bdi>
      </div>
      <div className="flex flex-col gap-3">
        <FormError
          message={
            deleteAccount.isError ? t("account.delete.page.failed") : undefined
          }
        />
        <Button
          variant="destructive"
          disabled={deleteAccount.isPending}
          onClick={() => deleteAccount.mutate(token)}
        >
          {deleteAccount.isPending ? <Spinner /> : null}
          {t("account.delete.page.cta")}
        </Button>
        <QuietLink href={pathsConfig.dashboard.user.settings.index}>
          {deleteAccount.isError
            ? t("account.link.settings")
            : t("account.delete.page.keep")}
        </QuietLink>
      </div>
    </AuthCard>
  );
};

const Deleted = () => {
  const { t } = useTranslation("auth");
  const card = useRef<HTMLDivElement>(null);
  // The button that had the focus is gone: say what happened instead.
  useEffect(() => card.current?.focus(), []);

  return (
    <AuthCard>
      <FocusCardHeader
        ref={card}
        tabIndex={-1}
        className="outline-none"
        icon={<Icons.CheckCircle2 />}
        title={t("account.delete.page.done.title")}
        description={t("account.delete.page.done.description")}
      />
      <TurboLink
        href={pathsConfig.index}
        className={buttonVariants({ variant: "outline" })}
      >
        {t("account.delete.page.done.home")}
      </TurboLink>
    </AuthCard>
  );
};

const Ended = ({ isSignedIn }: { readonly isSignedIn: boolean }) => {
  const { t } = useTranslation("auth");
  return (
    <AuthCard>
      <FocusCardHeader
        icon={<Icons.TriangleAlert />}
        title={t("account.link.ended")}
        description={t("account.delete.page.ended")}
      />
      <TurboLink
        href={
          isSignedIn
            ? pathsConfig.dashboard.user.settings.index
            : pathsConfig.auth.login
        }
        className={buttonVariants({ variant: "outline" })}
      >
        {isSignedIn ? t("account.link.settings") : t("goToLogin")}
      </TurboLink>
    </AuthCard>
  );
};

const OtherAccount = () => {
  const { t } = useTranslation("auth");
  const signOut = useMutation({
    ...auth.mutations.signOut,
    // The same link again, now with nobody signed in.
    onSuccess: () => window.location.reload(),
  });
  return (
    <AuthCard>
      <FocusCardHeader
        icon={<Icons.Info />}
        title={t("account.link.otherAccount.title")}
        description={t("account.link.otherAccount.description")}
      />
      <Button
        variant="outline"
        disabled={signOut.isPending || signOut.isSuccess}
        onClick={() => signOut.mutate(undefined)}
      >
        {signOut.isPending ? <Spinner /> : null}
        {t("logout.cta")}
      </Button>
    </AuthCard>
  );
};
