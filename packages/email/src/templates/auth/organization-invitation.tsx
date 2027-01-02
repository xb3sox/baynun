import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { personal } from "../../utils/personal";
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

/** Which workspace is in the heading, who asks and what for under it. */
export const OrganizationInvitation = async ({
  url,
  inviter,
  inviterEmail,
  organization,
  locale,
}: Props) => {
  const { t } = await getTranslation({
    locale,
    ns: ["organization", "common"],
  });
  const sender = { inviter: personal(inviter) };
  // The name is whatever they typed: the address says who it is.
  const named = {
    inviter: `${sender.inviter} (${personal(inviterEmail)})`,
  };

  return (
    <Layout
      origin={getOrigin(url)}
      locale={locale}
      preview={t("members.invite.email.preview", sender)}
    >
      <Heading>
        {t("common:lifecycleEmail.invitation.heading", {
          organization: personal(organization),
        })}
      </Heading>

      <Text>{t("members.invite.email.body", named)}</Text>

      <Button href={url}>{t("members.invite.email.cta")}</Button>
      <Text muted>{t("members.invite.email.disclaimer")}</Text>
      <CopyLink url={url} label={t("members.invite.email.or")} />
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
  inviterEmail: "john@example.com",
  organization: "Acme Inc",
};

export default OrganizationInvitation;
