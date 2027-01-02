import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { unbroken } from "../../utils/personal";
import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.EXPORT_READY] &
  CommonEmailProps;

export const ExportReady = async ({ url, expiresOn, locale }: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.exportReady.preview")}
      heading={t("lifecycleEmail.exportReady.heading")}
      body={t("lifecycleEmail.exportReady.body", {
        date: unbroken(expiresOn),
      })}
      cta={t("lifecycleEmail.exportReady.cta")}
    />
  );
};

ExportReady.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.exportReady.subject");
};

ExportReady.PreviewProps = {
  url: "http://localhost:3000/api/storage/exports/123",
  expiresOn: "12 ديسمبر 2026",
  locale: "ar",
};

export default ExportReady;
