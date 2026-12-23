"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState, useSyncExternalStore } from "react";

import { AuthProvider } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@workspace/ui-web/tabs";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { TurboLink } from "~/modules/common/turbo-link";

import { EmailOtpLoginForm } from "./email-otp";
import { MagicLinkLoginForm } from "./magic-link";
import { PasswordLoginForm } from "./password";

import type { LoginOption } from "./constants";

const LOGIN_OPTIONS_DETAILS = {
  [AuthProvider.PASSWORD]: {
    lastUsedMethodId: "email",
    component: PasswordLoginForm,
    label: "password",
  },
  [AuthProvider.MAGIC_LINK]: {
    lastUsedMethodId: AuthProvider.MAGIC_LINK,
    component: MagicLinkLoginForm,
    label: "login.magicLink.label",
  },
  [AuthProvider.EMAIL_OTP]: {
    lastUsedMethodId: AuthProvider.EMAIL_OTP,
    component: EmailOtpLoginForm,
    label: "login.emailOtp.label",
  },
} as const;

const noSubscription = () => () => undefined;

interface LoginFormProps {
  readonly options: LoginOption[];
  readonly redirectTo?: string;
  readonly email?: string;
  readonly onTwoFactorRedirect?: () => void;
}

export const LoginForm = ({
  options,
  redirectTo,
  email,
  onTwoFactorRedirect,
}: LoginFormProps) => {
  const { t } = useTranslation(["auth", "common"]);
  // Read from a browser cookie: the server render cannot know it, so the first
  // client render must not use it either.
  const lastUsed = useSyncExternalStore(
    noSubscription,
    () =>
      options.find((provider) =>
        authClient.isLastUsedLoginMethod(
          LOGIN_OPTIONS_DETAILS[provider].lastUsedMethodId,
        ),
      ),
    () => undefined,
  );
  const [picked, setPicked] = useState<LoginOption>();
  const mainOption = picked ?? lastUsed ?? options[0];

  if (!options.length || !mainOption) {
    return null;
  }

  if (options.length === 1) {
    const Component = LOGIN_OPTIONS_DETAILS[mainOption].component;
    return (
      <Component
        redirectTo={redirectTo}
        email={email}
        onTwoFactorRedirect={onTwoFactorRedirect}
      />
    );
  }

  return (
    <Tabs
      value={mainOption}
      onValueChange={(value: LoginOption) => setPicked(value)}
      className="flex w-full flex-col items-center justify-center gap-2"
    >
      <TabsList variant="static" className="w-full">
        {options.map((provider) => (
          <TabsTrigger
            key={provider}
            value={provider}
            className="relative w-full min-w-0 px-1.5 text-center leading-snug whitespace-normal"
          >
            {t(LOGIN_OPTIONS_DETAILS[provider].label)}

            {provider === lastUsed && (
              <Badge className="absolute end-0 top-0 z-10 -translate-y-1/2 shadow-sm">
                {t("lastUsed")}
              </Badge>
            )}
          </TabsTrigger>
        ))}
      </TabsList>

      {options.map((provider) => {
        const Component = LOGIN_OPTIONS_DETAILS[provider].component;
        return (
          <TabsContent key={provider} value={provider} className="mt-4 w-full">
            <Suspense>
              <Component
                redirectTo={redirectTo}
                email={email}
                onTwoFactorRedirect={onTwoFactorRedirect}
              />
            </Suspense>
          </TabsContent>
        );
      })}
    </Tabs>
  );
};

export const LoginCta = () => {
  const { t } = useTranslation("auth");
  const searchParams = useSearchParams();

  return (
    <div className="flex items-center justify-center pt-2">
      <div className="text-muted-foreground text-sm">
        {t("register.alreadyHaveAccount")}
        <TurboLink
          href={
            searchParams.size > 0
              ? `${pathsConfig.auth.login}?${searchParams.toString()}`
              : pathsConfig.auth.login
          }
          className="hover:text-primary inline-flex min-h-6 items-center ps-2 font-medium underline underline-offset-4"
        >
          {t("login.cta")}
        </TurboLink>
      </div>
    </div>
  );
};
