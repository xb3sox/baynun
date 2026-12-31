import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { personal } from "../../utils/personal";
import { Button } from "../_components/button";
import { Layout } from "../_components/layout/layout";
import { NotYou } from "../_components/not-you";
import { CopyLink, Heading, Text } from "../_components/text";

import type {
  EmailVariables,
  EmailTemplate,
  CommonEmailProps,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.CHANGE_EMAIL] &
  CommonEmailProps;

export const ChangeEmail = async ({ url, locale, ...props }: Props) => {
  const newEmail = personal(props.newEmail);
  const { t, i18n } = await getTranslation({ locale, ns: "auth" });
  const origin = getOrigin(url);

  return (
    <Layout
      origin={origin}
      locale={locale}
      preview={t("account.email.change.email.preview", { newEmail })}
    >
      <Heading>{t("account.email.change.email.subject")}</Heading>

      <Text>
        {t("account.email.change.email.body")}
        <br />
        {/* On its own line: a full stop beside it would read as part of it. */}
        <strong className="font-semibold">{newEmail}</strong>
      </Text>
      <Text>{t("account.email.change.email.confirm")}</Text>
      <Button href={url}>{t("account.email.change.email.cta")}</Button>
      <NotYou
        i18n={i18n}
        i18nKey="account.email.change.email.disclaimer"
        origin={origin}
      />
      <CopyLink url={url} label={t("account.email.change.email.or")} />
    </Layout>
  );
};

ChangeEmail.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "auth" });
  return t("account.email.change.email.subject");
};

ChangeEmail.PreviewProps = {
  url: "http://localhost:3000/api/auth/verify-email?token=123&callbackURL=/dashboard/settings",
  locale: "en",
  newEmail: "john@doe.com",
};

export default ChangeEmail;
