import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "../_components/button";
import { Layout } from "../_components/layout/layout";
import { CopyLink, Heading, Text } from "../_components/text";

import type {
  EmailVariables,
  EmailTemplate,
  CommonEmailProps,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.CONFIRM_EMAIL] &
  CommonEmailProps;

export const ResetPassword = async ({ url, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  const origin = getOrigin(url);

  return (
    <Layout
      origin={origin}
      locale={locale}
      preview={t("account.password.update.email.preview")}
    >
      <Heading>{t("account.password.update.email.subject")}</Heading>

      <Text>{t("account.password.update.email.body")}</Text>

      <Button href={url}>{t("account.password.update.email.cta")}</Button>
      <CopyLink url={url} label={t("account.password.update.email.or")} />

      <Text muted>{t("account.password.update.email.disclaimer")}</Text>
    </Layout>
  );
};

ResetPassword.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  return t("account.password.update.email.subject");
};

ResetPassword.PreviewProps = {
  url: "http://localhost:3000/api/auth/reset-password/KwiyWf9xsTrfndZY5a0stg4p?callbackURL=/auth/password/update",
  locale: "en",
};

export default ResetPassword;
