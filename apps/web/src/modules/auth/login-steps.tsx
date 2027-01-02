"use client";

import { useState } from "react";

import { AuthProvider, generateName, SecondFactor } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { FieldSeparator } from "@workspace/ui-web/field";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";

import { authConfig } from "~/config/auth";

import { AnonymousLogin } from "./form/anonymous";
import { CheckInbox } from "./form/check-inbox";
import { LOGIN_OPTIONS } from "./form/login/constants";
import { EmailCodeStep, useEmailCode } from "./form/login/email-otp";
import { LoginForm } from "./form/login/form";
import { PasskeyLogin } from "./form/login/passkey";
import { SocialProviders } from "./form/social-providers";
import { TwoFactorForm } from "./form/two-factor";
import { AuthCard } from "./layout/auth-card";
import { QuietButton, RegisterCta } from "./layout/auth-links";
import { AFTER_SIGN_IN } from "./lib/after-sign-in";
import { auth } from "./lib/api";
import { authErrorPath } from "./lib/invite-only";
import { useEmailSend } from "./lib/use-email-send";

import type { LoginOption } from "./form/login/constants";
import type { SocialProvider } from "@workspace/auth";

const NO_SOCIAL_PROVIDERS: readonly SocialProvider[] = [];

const LoginStep = {
  FORM: "form",
  LINK_SENT: "linkSent",
  CODE_SENT: "codeSent",
  TWO_FACTOR: "twoFactor",
} as const;

type LoginStep = (typeof LoginStep)[keyof typeof LoginStep];

interface LoginStepsProps {
  readonly redirectTo?: string;
  readonly invitationId?: string;
  readonly email?: string;
  /** Then the link under the card asks for an invite. */
  readonly isInviteOnly: boolean;
  /** Configured on the server; unconfigured providers get no button. */
  readonly socialProviders?: readonly SocialProvider[];
}

/** The sign-in card and the steps that can take its place. */
export const LoginSteps = ({
  redirectTo = AFTER_SIGN_IN,
  invitationId,
  email: initialEmail,
  isInviteOnly,
  socialProviders = NO_SOCIAL_PROVIDERS,
}: LoginStepsProps) => {
  const { t } = useTranslation(["auth", "organization"]);
  const [step, setStep] = useState<LoginStep>(LoginStep.FORM);
  const [email, setEmail] = useState(initialEmail);
  // The tab to come back to from a sent link or code.
  const [option, setOption] = useState<LoginOption>();

  const [isBack, setIsBack] = useState(false);

  const link = useEmailSend(
    auth.mutations.signIn.magicLink,
    (address) => ({
      email: address,
      name: generateName(address),
      callbackURL: redirectTo,
      errorCallbackURL: authErrorPath(redirectTo),
    }),
    (address) => {
      setEmail(address);
      setOption(AuthProvider.MAGIC_LINK);
      setStep(LoginStep.LINK_SENT);
    },
  );
  const code = useEmailCode((address) => {
    setEmail(address);
    setOption(AuthProvider.EMAIL_OTP);
    setStep(LoginStep.CODE_SENT);
  });
  const backToForm = () => {
    setIsBack(true);
    setStep(LoginStep.FORM);
  };

  if (step === LoginStep.TWO_FACTOR) {
    return <TwoFactor redirectTo={redirectTo} onBack={backToForm} />;
  }

  if (step === LoginStep.LINK_SENT && email) {
    return (
      <AuthCard>
        <CheckInbox
          title={t("login.magicLink.success.title")}
          sentTo={t("inbox.sentTo")}
          next={t("login.magicLink.success.description")}
          email={email}
          send={link}
          onChangeEmail={backToForm}
        />
      </AuthCard>
    );
  }

  if (step === LoginStep.CODE_SENT && email) {
    return (
      <AuthCard>
        <EmailCodeStep
          email={email}
          send={code}
          redirectTo={redirectTo}
          onChangeEmail={backToForm}
        />
      </AuthCard>
    );
  }

  const options = LOGIN_OPTIONS.filter(
    (provider) => authConfig.providers[provider],
  );

  return (
    <AuthCard
      isBack={isBack}
      footer={<RegisterCta isInviteOnly={isInviteOnly} />}
    >
      <FocusCardHeader
        title={t("login.header.title")}
        description={
          invitationId && t("organization:invitations.disclaimer.description")
        }
      />

      <SocialProviders
        providers={socialProviders}
        redirectTo={redirectTo}
        context="signin"
      />
      {socialProviders.length > 0 && options.length > 0 && (
        <FieldSeparator>{t("divider")}</FieldSeparator>
      )}

      <LoginForm
        options={options}
        initialOption={option}
        redirectTo={redirectTo}
        email={email}
        onEmail={setEmail}
        link={link}
        code={code}
        onTwoFactorRedirect={() => setStep(LoginStep.TWO_FACTOR)}
      />

      {(authConfig.providers.passkey || authConfig.providers.anonymous) && (
        <div className="flex flex-col gap-2">
          {authConfig.providers.passkey && (
            <PasskeyLogin redirectTo={redirectTo} />
          )}
          {authConfig.providers.anonymous && (
            <AnonymousLogin redirectTo={redirectTo} />
          )}
        </div>
      )}
    </AuthCard>
  );
};

interface TwoFactorProps {
  readonly redirectTo?: string;
  readonly onBack: () => void;
}

const TwoFactor = ({ redirectTo, onBack }: TwoFactorProps) => {
  const [factor, setFactor] = useState<SecondFactor>(SecondFactor.TOTP);
  const { t } = useTranslation("auth");
  const other =
    factor === SecondFactor.TOTP ? SecondFactor.BACKUP_CODE : SecondFactor.TOTP;

  return (
    <AuthCard>
      <FocusCardHeader
        title={t(`login.twoFactor.${factor}.header.title`)}
        description={t(`login.twoFactor.${factor}.header.description`)}
      />
      <TwoFactorForm key={factor} factor={factor} redirectTo={redirectTo} />
      <div className="flex flex-col gap-2">
        <QuietButton onClick={() => setFactor(other)}>
          {t(`login.twoFactor.${other}.cta`)}
        </QuietButton>
        <QuietButton onClick={onBack}>
          {t("account.password.forgot.back")}
        </QuietButton>
      </div>
    </AuthCard>
  );
};
