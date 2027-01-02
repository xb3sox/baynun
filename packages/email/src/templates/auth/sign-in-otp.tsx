import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Layout } from "../_components/layout/layout";
import { Heading, Text } from "../_components/text";

import type {
  EmailVariables,
  EmailTemplate,
  CommonEmailProps,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.SIGN_IN_OTP] &
  CommonEmailProps;

export const SignInOtp = async ({ url, otp, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  const origin = getOrigin(url);

  return (
    <Layout
      locale={locale}
      origin={origin}
      preview={t("login.emailOtp.email.preview")}
    >
      <Heading>{t("login.emailOtp.email.subject")}</Heading>

      <Text>{t("login.emailOtp.email.body")}</Text>

      <code
        dir="ltr"
        // 6 px more at the left, for the space after the last digit.
        className="e-box bg-muted mb-4 block rounded-lg py-5 pr-4 pl-[22px] text-center font-mono text-[28px] leading-[36px] font-semibold tracking-[6px] whitespace-nowrap"
      >
        {otp}
      </code>

      <Text muted>{t("login.emailOtp.email.disclaimer")}</Text>
    </Layout>
  );
};

SignInOtp.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  return t("login.emailOtp.email.subject");
};

SignInOtp.PreviewProps = {
  otp: "123456",
  locale: "en",
  url: "http://localhost:3000",
};

export default SignInOtp;
