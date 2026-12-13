"use client";

import { memo, useState } from "react";

import { SecondFactor } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { toInternalPath } from "@workspace/shared/utils";
import { FieldSeparator } from "@workspace/ui-web/field";

import { authConfig } from "~/config/auth";

import { AnonymousLogin } from "./form/anonymous";
import { LOGIN_OPTIONS } from "./form/login/constants";
import { LoginForm } from "./form/login/form";
import { PasskeyLogin } from "./form/login/passkey";
import { RegisterCta } from "./form/register-form";
import { SocialProviders } from "./form/social-providers";
import { TwoFactorForm } from "./form/two-factor";
import { TwoFactorCta } from "./form/two-factor";
import { AuthHeader } from "./layout/header";
import { InvitationDisclaimer } from "./layout/invitation-disclaimer";

import type { LoginOption } from "./form/login/constants";
import type { SocialProvider } from "@workspace/auth";

const NO_SOCIAL_PROVIDERS: readonly SocialProvider[] = [];

const LoginStep = {
  FORM: "form",
  TWO_FACTOR: "twoFactor",
} as const;

type LoginStep = (typeof LoginStep)[keyof typeof LoginStep];

interface LoginFlowProps {
  readonly redirectTo?: string;
  readonly invitationId?: string;
  readonly email?: string;
  /** Configured on the server; unconfigured providers get no button. */
  readonly socialProviders?: readonly SocialProvider[];
}

export const LoginFlow = ({
  redirectTo,
  invitationId,
  email,
  socialProviders = NO_SOCIAL_PROVIDERS,
}: LoginFlowProps) => {
  const [step, setStep] = useState<LoginStep>(LoginStep.FORM);

  switch (step) {
    case LoginStep.FORM:
      return (
        <Login
          redirectTo={redirectTo}
          invitationId={invitationId}
          email={email}
          socialProviders={socialProviders}
          onTwoFactorRedirect={() => setStep(LoginStep.TWO_FACTOR)}
        />
      );
    case LoginStep.TWO_FACTOR:
      return <TwoFactor redirectTo={redirectTo} />;
  }
};

interface LoginProps extends LoginFlowProps {
  readonly onTwoFactorRedirect?: () => void;
}

const Login = memo<LoginProps>(
  ({
    redirectTo,
    invitationId,
    email,
    socialProviders = NO_SOCIAL_PROVIDERS,
    onTwoFactorRedirect,
  }) => {
    const { t } = useTranslation("auth");
    const options = Object.entries(authConfig.providers)
      .filter(
        ([provider, enabled]) =>
          enabled && LOGIN_OPTIONS.includes(provider as LoginOption),
      )
      .map(([provider]) => provider as LoginOption);

    return (
      <>
        <AuthHeader
          title={t("login.header.title")}
          description={t("login.header.description")}
        />

        {invitationId && <InvitationDisclaimer />}

        <div className="flex flex-col gap-2">
          <SocialProviders
            providers={socialProviders}
            redirectTo={redirectTo}
            context="signin"
          />
          {authConfig.providers.passkey && (
            <PasskeyLogin redirectTo={redirectTo} />
          )}
        </div>

        {(socialProviders.length > 0 || authConfig.providers.passkey) &&
          options.length > 0 && <FieldSeparator>{t("divider")}</FieldSeparator>}

        <div className="flex flex-col gap-2">
          <LoginForm
            options={options}
            redirectTo={redirectTo}
            email={email}
            onTwoFactorRedirect={onTwoFactorRedirect}
          />

          {authConfig.providers.anonymous && (
            <AnonymousLogin redirectTo={toInternalPath(redirectTo)} />
          )}
        </div>

        <RegisterCta />
      </>
    );
  },
);

const TwoFactor = memo<LoginFlowProps>(({ redirectTo }) => {
  const [factor, setFactor] = useState<SecondFactor>(SecondFactor.TOTP);
  const { t } = useTranslation("auth");

  const Form = TwoFactorForm[factor];
  const Cta =
    factor === SecondFactor.TOTP
      ? TwoFactorCta[SecondFactor.BACKUP_CODE]
      : TwoFactorCta[SecondFactor.TOTP];

  return (
    <>
      <AuthHeader
        title={t(`login.twoFactor.${factor}.header.title`)}
        description={t(`login.twoFactor.${factor}.header.description`)}
      />

      <Form redirectTo={redirectTo} />
      <Cta onFactorChange={setFactor} />
    </>
  );
});
