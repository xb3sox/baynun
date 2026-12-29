import * as React from "react";

import { Trans } from "@workspace/i18n";
import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { ESCAPE_VALUES, personal } from "../../utils/personal";
import { Button } from "../_components/button";
import { Layout } from "../_components/layout/layout";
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
        <Trans
          i18n={i18n}
          ns="auth"
          i18nKey="account.email.change.email.body"
          values={{ newEmail }}
          {...ESCAPE_VALUES}
          components={{
            bold: <strong />,
          }}
        />
      </Text>
      <Button href={url}>{t("account.email.change.email.cta")}</Button>
      <CopyLink url={url} label={t("account.email.change.email.or")} />

      <Text muted>{t("account.email.change.email.disclaimer")}</Text>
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
