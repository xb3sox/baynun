import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { personal } from "../../utils/personal";
import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.SECURITY_ALERT] &
  CommonEmailProps;

export const SecurityAlert = async ({ url, device, time, locale }: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.securityAlert.preview")}
      heading={t("lifecycleEmail.securityAlert.heading")}
      body={t("lifecycleEmail.securityAlert.body")}
      facts={[
        { label: t("lifecycleEmail.facts.device"), value: personal(device) },
        { label: t("lifecycleEmail.facts.time"), value: time },
      ]}
      next={t("lifecycleEmail.securityAlert.note")}
      cta={t("lifecycleEmail.securityAlert.cta")}
    />
  );
};

SecurityAlert.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.securityAlert.subject");
};

SecurityAlert.PreviewProps = {
  url: "http://localhost:3000/dashboard/settings/security",
  device: "Chrome على macOS",
  time: "5 ديسمبر 2026، 10:00",
  locale: "ar",
};

export default SecurityAlert;
