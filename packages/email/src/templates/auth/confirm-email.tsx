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

export const ConfirmEmail = async ({ url, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  const origin = getOrigin(url);

  return (
    <Layout
      origin={origin}
      locale={locale}
      preview={t("account.email.confirm.email.preview")}
    >
      <Heading>{t("account.email.confirm.email.subject")}</Heading>

      <Text>{t("account.email.confirm.email.body")}</Text>

      <Button href={url}>{t("account.email.confirm.email.cta")}</Button>
      <CopyLink url={url} label={t("account.email.confirm.email.or")} />

      <Text muted>{t("account.email.confirm.email.disclaimer")}</Text>
    </Layout>
  );
};

ConfirmEmail.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  return t("account.email.confirm.email.subject");
};

ConfirmEmail.PreviewProps = {
  url: "http://localhost:3000/api/auth/verify-email?token=123&callbackURL=/dashboard",
  locale: "en",
};

export default ConfirmEmail;
