"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { FieldSeparator } from "@workspace/ui-web/field";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";

import { authConfig } from "~/config/auth";
import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/client";
import { TurboLink } from "~/modules/common/turbo-link";

import { AnonymousLogin } from "./form/anonymous";
import { CheckInbox } from "./form/check-inbox";
import { EmailForm } from "./form/email-form";
import { EmailCodeStep, useEmailCode } from "./form/login/email-otp";
import { RegisterForm } from "./form/register-form";
import { SocialProviders } from "./form/social-providers";
import { AuthCard } from "./layout/auth-card";
import { LoginCta, QuietButton } from "./layout/auth-links";
import { AFTER_SIGN_IN } from "./lib/after-sign-in";
import { auth } from "./lib/api";
import { useEmailSend } from "./lib/use-email-send";

import type { SocialProvider } from "@workspace/auth";

const RegisterStep = {
  PASSWORD: "password",
  LINK_SENT: "linkSent",
  CODE: "code",
  CODE_SENT: "codeSent",
} as const;

type RegisterStep = (typeof RegisterStep)[keyof typeof RegisterStep];

interface RegisterFlowProps {
  readonly redirectTo?: string;
  readonly invitationId?: string;
  readonly email?: string;
  /** From the invite link: lets the invited person set a password (#1030). */
  readonly inviteToken?: string;
  /** The link is signed for this email and still works: the email is fixed. */
  readonly isInvited?: boolean;
  /** Invite-only sign-up (#1030): the answer must fit the uninvited too. */
  readonly isInviteOnly?: boolean;
  /** Configured on the server; unconfigured providers get no button. */
  readonly socialProviders: readonly SocialProvider[];
}

/** The sign-up card and the steps that can take its place. */
export const RegisterFlow = ({
  redirectTo = AFTER_SIGN_IN,
  invitationId,
  email: initialEmail,
  inviteToken,
  isInvited = false,
  isInviteOnly = false,
  socialProviders,
}: RegisterFlowProps) => {
  const { t } = useTranslation(["auth", "organization"]);
  const router = useRouter();
  const [step, setStep] = useState<RegisterStep>(RegisterStep.PASSWORD);
  const [email, setEmail] = useState(initialEmail);
  const [isBack, setIsBack] = useState(false);

  // The first link goes out with the sign-up itself; this sends it again.
  const verification = useEmailSend(
    auth.mutations.email.sendVerification,
    (address) => ({ email: address, callbackURL: redirectTo }),
  );
  const code = useEmailCode((address) => {
    setEmail(address);
    setStep(RegisterStep.CODE_SENT);
  });

  /**
   * Sign-up answers the same when it sends nothing, so an invitation that
   * ended while this page was open is asked about first. The page then loads
   * again and says what happened. A failed check never stops a sign-up.
   */
  const isStillOpen = async () => {
    if (!isInviteOnly || !isInvited || !initialEmail || !inviteToken) {
      return true;
    }
    try {
      const { status } = await handle(api.auth["invitation-status"].$post)({
        json: { email: initialEmail, inviteToken, invitationId },
      });
      if (status === "open") return true;
    } catch {
      return true;
    }
    router.refresh();
    return false;
  };

  const backTo = (form: RegisterStep) => {
    setIsBack(true);
    setStep(form);
  };

  if (step === RegisterStep.LINK_SENT && email) {
    return (
      <AuthCard>
        {isInviteOnly && !isInvited ? (
          // Nothing was sent: a password needs the link from the invitation.
          // Said to everyone, with no resend: it must not tell who is invited.
          <CheckInbox
            title={t("register.inviteOnly.sent.title")}
            sentTo={t("register.inviteOnly.sent.to")}
            next={t("register.inviteOnly.sent.description")}
            email={email}
            onChangeEmail={() => backTo(RegisterStep.PASSWORD)}
          >
            <TurboLink
              href={`${pathsConfig.auth.login}?${new URLSearchParams({ redirectTo })}`}
              className={buttonVariants({ variant: "outline" })}
            >
              {t("register.inviteOnly.sent.signIn")}
            </TurboLink>
          </CheckInbox>
        ) : (
          <CheckInbox
            title={t("register.success.title")}
            sentTo={t("inbox.sentTo")}
            next={t("register.success.description")}
            email={email}
            send={verification}
            onChangeEmail={
              isInvited ? undefined : () => backTo(RegisterStep.PASSWORD)
            }
          />
        )}
      </AuthCard>
    );
  }

  if (step === RegisterStep.CODE_SENT && email) {
    return (
      <AuthCard>
        <EmailCodeStep
          email={email}
          send={code}
          redirectTo={redirectTo}
          onChangeEmail={
            isInvited ? undefined : () => backTo(RegisterStep.CODE)
          }
        />
      </AuthCard>
    );
  }

  const isCode = step === RegisterStep.CODE;
  const isGuestAllowed = authConfig.providers.anonymous && !isInviteOnly;

  return (
    <AuthCard isBack={isBack} footer={<LoginCta />}>
      <FocusCardHeader
        title={t("register.header.title")}
        description={
          invitationId
            ? t("organization:invitations.disclaimer.description")
            : t("register.header.description")
        }
      />

      <SocialProviders
        providers={socialProviders}
        redirectTo={redirectTo}
        context="signup"
      />
      {socialProviders.length > 0 && (
        <FieldSeparator>{t("divider")}</FieldSeparator>
      )}

      {isCode ? (
        <EmailForm
          id="email-otp-login"
          email={email}
          onEmail={setEmail}
          isInvited={isInvited}
          send={code}
        >
          {t("login.emailOtp.cta")}
        </EmailForm>
      ) : (
        <RegisterForm
          redirectTo={redirectTo}
          email={email}
          onEmail={setEmail}
          inviteToken={inviteToken}
          isInvited={isInvited}
          canSend={isStillOpen}
          onSent={(address) => {
            verification.wait.start(address);
            setEmail(address);
            setStep(RegisterStep.LINK_SENT);
          }}
        />
      )}

      {(authConfig.providers.emailOtp || isGuestAllowed) && (
        <div className="flex flex-col gap-2">
          {authConfig.providers.emailOtp && (
            <QuietButton
              onClick={() =>
                setStep(isCode ? RegisterStep.PASSWORD : RegisterStep.CODE)
              }
            >
              {isCode ? t("register.usePassword") : t("register.useCode")}
            </QuietButton>
          )}
          {isGuestAllowed && <AnonymousLogin redirectTo={redirectTo} />}
        </div>
      )}
    </AuthCard>
  );
};
