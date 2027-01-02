import * as React from "react";
import * as z from "zod";

import { getTranslation } from "@workspace/i18n/server";
import { getOrigin } from "@workspace/shared/utils";

import { personal } from "../utils/personal";
import { Facts } from "./_components/facts";
import { Layout } from "./_components/layout/layout";
import { Heading, Message } from "./_components/text";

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
  // Only a plain address becomes a link; anything else stays text.
  const address = z.email().safeParse(email).data;

  return (
    <Layout
      origin={getOrigin(url)}
      locale={i18n.language}
      preview={personal(message)}
    >
      <Heading>{t("contact.email.body")}</Heading>
      <Facts
        locale={i18n.language}
        items={[
          { label: t("common:name"), value: personal(name) },
          {
            label: t("common:email"),
            value: address ?? personal(email),
            href: address && `mailto:${address}`,
          },
        ]}
      />
      <Message>{message}</Message>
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
