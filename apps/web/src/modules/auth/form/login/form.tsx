"use client";

import { Suspense, useState } from "react";

import { AuthProvider } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@workspace/ui-web/tabs";

import { useLastUsed } from "../../lib/use-last-used";
import { EmailForm } from "../email-form";
import { LastUsedBadge } from "../parts";
import { PasswordLoginForm } from "./password";

import type { EmailSend } from "../../lib/use-email-send";
import type { LoginOption } from "./constants";

const LABELS = {
  [AuthProvider.PASSWORD]: "password",
  [AuthProvider.MAGIC_LINK]: "login.magicLink.label",
  [AuthProvider.EMAIL_OTP]: "login.emailOtp.label",
} as const;

/** The auth server remembers a password sign-in as "email". */
const LAST_USED_IDS = {
  [AuthProvider.PASSWORD]: "email",
  [AuthProvider.MAGIC_LINK]: AuthProvider.MAGIC_LINK,
  [AuthProvider.EMAIL_OTP]: AuthProvider.EMAIL_OTP,
} as const;

interface LoginFormProps {
  readonly options: readonly LoginOption[];
  /** Opens first, before the method used last time. */
  readonly initialOption?: LoginOption;
  readonly redirectTo?: string;
  readonly email?: string;
  readonly onEmail?: (email: string) => void;
  readonly link: EmailSend;
  readonly code: EmailSend;
  readonly onTwoFactorRedirect?: () => void;
}

export const LoginForm = ({
  options,
  initialOption,
  ...props
}: LoginFormProps) => {
  const { t } = useTranslation("auth");
  const lastUsedId = useLastUsed(
    options.map((provider) => LAST_USED_IDS[provider]),
  );
  const lastUsed = options.find(
    (provider) => LAST_USED_IDS[provider] === lastUsedId,
  );
  const [picked, setPicked] = useState(initialOption);
  const mainOption = picked ?? lastUsed ?? options[0];

  if (!mainOption) {
    return null;
  }

  if (options.length === 1) {
    return <Method option={mainOption} {...props} />;
  }

  return (
    <Tabs
      value={mainOption}
      onValueChange={(value: LoginOption) => setPicked(value)}
      className="flex w-full flex-col gap-5"
    >
      <TabsList variant="static" className="w-full">
        {options.map((provider) => (
          <TabsTrigger
            key={provider}
            value={provider}
            // As tall as the fields: 36 px with a mouse, 44 for a finger.
            className="relative w-full min-w-0 px-1.5 text-center leading-snug whitespace-normal md:group-data-[variant=static]/tabs-list:min-h-8"
          >
            {t(LABELS[provider])}

            {provider === lastUsed && <LastUsedBadge isCorner />}
          </TabsTrigger>
        ))}
      </TabsList>

      {options.map((provider) => (
        <TabsContent key={provider} value={provider} className="w-full">
          <Suspense>
            <Method option={provider} {...props} />
          </Suspense>
        </TabsContent>
      ))}
    </Tabs>
  );
};

const Method = ({
  option,
  redirectTo,
  email,
  onEmail,
  link,
  code,
  onTwoFactorRedirect,
}: Omit<LoginFormProps, "options" | "initialOption"> & {
  readonly option: LoginOption;
}) => {
  const { t } = useTranslation("auth");

  switch (option) {
    case AuthProvider.PASSWORD:
      return (
        <PasswordLoginForm
          redirectTo={redirectTo}
          email={email}
          onEmail={onEmail}
          onTwoFactorRedirect={onTwoFactorRedirect}
        />
      );
    case AuthProvider.MAGIC_LINK:
      return (
        <EmailForm
          id="magic-link-login"
          email={email}
          onEmail={onEmail}
          send={link}
        >
          {t("login.magicLink.cta")}
        </EmailForm>
      );
    case AuthProvider.EMAIL_OTP:
      return (
        <EmailForm
          id="email-otp-login"
          email={email}
          onEmail={onEmail}
          send={code}
        >
          {t("login.emailOtp.cta")}
        </EmailForm>
      );
  }
};
