import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { withoutOverrides } from "../utils/personal";
import { Layout } from "./_components/layout/layout";
import { Heading, Text } from "./_components/text";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.APPOINTMENT_NOTICE] &
  CommonEmailProps;

/**
 * A customer notice for a staff action on an appointment request (issue
 * #145). The body is the same translated text the conversation stores.
 */
export const AppointmentNotice = async ({ locale, ...props }: Props) => {
  const body = withoutOverrides(props.body);
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <Layout locale={i18n.language} preview={body}>
      <Heading>{t("appointmentNotice.email.subject")}</Heading>
      {/* In the customer's language, which may not be the email's. */}
      <Text dir="auto">{body}</Text>
    </Layout>
  );
};

AppointmentNotice.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("appointmentNotice.email.subject");
};

AppointmentNotice.PreviewProps = {
  body: "Your appointment is confirmed for Thursday, 3 January 2030 at 1:30 AM (Arabia Standard Time).",
  locale: "en",
};

export default AppointmentNotice;
