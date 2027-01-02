import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { personal, shortName } from "../utils/personal";
import { Layout } from "./_components/layout/layout";
import { Heading, Link, Message, Text } from "./_components/text";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.VISITOR_REPLY] &
  CommonEmailProps;

const KEY = "lifecycleEmail.visitorReply";

/** Longer names are cut in the subject, which an inbox shows on one line. */
const NAME_IN_SUBJECT = 30;

/**
 * A teammate answered a customer who had already left the chat. It is the
 * business's own email: no Baynun logo or footer.
 */
export const VisitorReply = async ({
  store,
  message,
  unsubscribeUrl,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <Layout locale={i18n.language} preview={personal(message)}>
      <Heading>{t(`${KEY}.subject`, { store: personal(store) })}</Heading>
      <Message boxed className="mb-5">
        {message}
      </Message>
      <Text>{t(`${KEY}.answer`)}</Text>
      <Text muted className="mb-0">
        <Link href={unsubscribeUrl}>{t(`${KEY}.unsubscribe`)}</Link>
      </Text>
    </Layout>
  );
};

VisitorReply.subject = async ({ store, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t(`${KEY}.subject`, {
    store: personal(shortName(store, NAME_IN_SUBJECT)),
  });
};

VisitorReply.PreviewProps = {
  store: "متجر الريف",
  message: "مرحبًا سارة، المقاس متوفر الآن.\nنشحن الطلب غدًا صباحًا.",
  unsubscribeUrl:
    "http://localhost:3000/api/escalation/unsubscribe/abc?token=def",
  locale: "ar",
} satisfies Props;

export default VisitorReply;
