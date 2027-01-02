import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "../_components/button";
import { Layout } from "../_components/layout/layout";
import { Heading, Text } from "../_components/text";

import type {
  EmailVariables,
  EmailTemplate,
  CommonEmailProps,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.PASSWORD_CHANGED] &
  CommonEmailProps;

/** `url` is the page that asks for a reset link. */
export const PasswordChanged = async ({ url, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "auth" });

  return (
    <Layout
      origin={getOrigin(url)}
      locale={locale}
      preview={t("account.password.changed.email.preview")}
    >
      <Heading>{t("account.password.changed.email.heading")}</Heading>

      <Text>{t("account.password.changed.email.body")}</Text>
      <Text>{t("account.password.changed.email.notYou")}</Text>

      <Button href={url}>{t("account.password.changed.email.cta")}</Button>
    </Layout>
  );
};

PasswordChanged.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  return t("account.password.changed.email.subject");
};

PasswordChanged.PreviewProps = {
  url: "http://localhost:3000/en/auth/password/forgot",
  locale: "en",
};

export default PasswordChanged;
