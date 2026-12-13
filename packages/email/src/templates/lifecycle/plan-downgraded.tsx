import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.PLAN_DOWNGRADED] &
  CommonEmailProps;

export const PlanDowngraded = async ({ url, locale }: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.planDowngraded.preview")}
      heading={t("lifecycleEmail.planDowngraded.heading")}
      body={t("lifecycleEmail.planDowngraded.body")}
      cta={t("lifecycleEmail.planDowngraded.cta")}
    />
  );
};

PlanDowngraded.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.planDowngraded.subject");
};

PlanDowngraded.PreviewProps = {
  url: "http://localhost:3000/dashboard/billing",
  locale: "ar",
};

export default PlanDowngraded;
