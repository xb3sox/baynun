import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { personal, withoutOverrides } from "../utils/personal";
import { Layout } from "./_components/layout/layout";
import { Heading, Text } from "./_components/text";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.CONTACT_FORM] &
  CommonEmailProps;

export const ContactForm = async ({
  url,
  name,
  email,
  message,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({
    locale,
    ns: ["common", "marketing"],
  });

  return (
    <Layout
      origin={getOrigin(url)}
      locale={i18n.language}
      preview={personal(message)}
    >
      <Heading>{t("contact.email.body")}</Heading>
      <Text className="my-1">
        <strong>{t("common:name")}:</strong> {personal(name)}
      </Text>
      <Text className="my-1">
        <strong>{t("common:email")}:</strong> {personal(email)}
      </Text>
      <Text className="mb-0">
        <strong>{t("common:message")}:</strong>
      </Text>
      {/* The sender's own line breaks and direction. */}
      <Text dir="auto" className="mt-1 whitespace-pre-line">
        {withoutOverrides(message)}
      </Text>
    </Layout>
  );
};

ContactForm.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "marketing" });
  return t("contact.email.subject");
};

ContactForm.PreviewProps = {
  url: "http://localhost:3000",
  name: "John Doe",
  email: "john.doe@example.com",
  message: "Hello, I'm interested in your services.",
};

export default ContactForm;
