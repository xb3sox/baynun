import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { Button } from "../_components/button";
import { Layout } from "../_components/layout/layout";
import { CopyLink, Heading, Text } from "../_components/text";

import type {
  EmailTemplate,
  EmailVariables,
  CommonEmailProps,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.DELETE_ACCOUNT] &
  CommonEmailProps;

export const DeleteAccount = async ({ url, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  const origin = getOrigin(url);

  return (
    <Layout
      origin={origin}
      locale={locale}
      preview={t("account.delete.email.preview")}
    >
      <Heading>{t("account.delete.email.subject")}</Heading>

      <Text>{t("account.delete.email.body")}</Text>

      <Button href={url}>{t("account.delete.email.cta")}</Button>
      <CopyLink url={url} label={t("account.delete.email.or")} />

      <Text muted>{t("account.delete.email.disclaimer")}</Text>
    </Layout>
  );
};

DeleteAccount.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  return t("account.delete.email.subject");
};

DeleteAccount.PreviewProps = {
  url: "http://localhost:3000/api/auth/delete-user/callback?token=123&callbackURL=/",
  locale: "en",
};

export default DeleteAccount;
