import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.WIN_BACK] & CommonEmailProps;

/** 14 days after a store canceled (issue #585): one invite back, once. */
export const WinBack = async ({ url, unsubscribeUrl, locale }: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.winBack.preview")}
      heading={t("lifecycleEmail.winBack.heading")}
      body={t("lifecycleEmail.winBack.body")}
      note={t("lifecycleEmail.winBack.note")}
      cta={t("lifecycleEmail.winBack.cta")}
      unsubscribe={{
        url: unsubscribeUrl,
        label: t("lifecycleEmail.winBack.unsubscribe"),
      }}
    />
  );
};

WinBack.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.winBack.subject");
};

WinBack.PreviewProps = {
  url: "http://localhost:3000/ar/pricing",
  unsubscribeUrl: "http://localhost:3000/ar/email/unsubscribe?u=abc&t=def",
  locale: "ar",
};

export default WinBack;
