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

type Props = EmailVariables[typeof EmailTemplate.ORGANIZATION_INVITATION] &
  CommonEmailProps;

export const OrganizationInvitation = async ({
  url,
  locale,
  ...props
}: Props) => {
  const inviter = personal(props.inviter);
  const organization = personal(props.organization);
  const { t, i18n } = await getTranslation({ locale, ns: "organization" });
  const origin = getOrigin(url);

  return (
    <Layout
      origin={origin}
      locale={locale}
      preview={t("members.invite.email.preview", { inviter })}
    >
      <Heading>{t("members.invite.email.subject")}</Heading>

      <Text>
        <Trans
          i18n={i18n}
          i18nKey="members.invite.email.body"
          ns="organization"
          values={{ inviter, organization }}
          {...ESCAPE_VALUES}
          components={{
            bold: <strong />,
          }}
        />
      </Text>

      <Button href={url}>{t("members.invite.email.cta")}</Button>
      <CopyLink url={url} label={t("members.invite.email.or")} />

      <Text muted>{t("members.invite.email.disclaimer")}</Text>
    </Layout>
  );
};

OrganizationInvitation.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "organization" });
  return t("members.invite.email.subject");
};

OrganizationInvitation.PreviewProps = {
  url: "http://localhost:3000/auth/join?invitationId=h4zI2pKJrQkP5NQljdA8W57wG0V8LHrv",
  locale: "en",
  inviter: "John Doe",
  organization: "Acme Inc",
};

export default OrganizationInvitation;
