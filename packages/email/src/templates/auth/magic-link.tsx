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

type Props = EmailVariables[typeof EmailTemplate.MAGIC_LINK] & CommonEmailProps;

export const MagicLink = async ({ url, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  const origin = getOrigin(url);

  return (
    <Layout
      origin={origin}
      locale={locale}
      preview={t("login.magicLink.email.preview")}
    >
      <Heading>{t("login.magicLink.email.subject")}</Heading>

      <Text>{t("login.magicLink.email.body")}</Text>

      <Button href={url}>{t("login.magicLink.email.cta")}</Button>
      <CopyLink url={url} label={t("login.magicLink.email.or")} />

      <Text muted>{t("login.magicLink.email.disclaimer")}</Text>
    </Layout>
  );
};

MagicLink.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  return t("login.magicLink.email.subject");
};

MagicLink.PreviewProps = {
  url: "http://localhost:3000/api/auth/magic-link/verify?token=123&callbackURL=/dashboard",
  locale: "en",
};

export default MagicLink;
