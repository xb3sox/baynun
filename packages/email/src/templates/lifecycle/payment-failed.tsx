import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { ltr, personal } from "../../utils/personal";
import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.PAYMENT_FAILED] &
  CommonEmailProps;

export const PaymentFailed = async ({ url, amount, plan, locale }: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.paymentFailed.preview")}
      heading={t("lifecycleEmail.paymentFailed.heading")}
      body={t("lifecycleEmail.paymentFailed.body")}
      facts={[
        { label: t("lifecycleEmail.facts.amount"), value: ltr(amount) },
        { label: t("lifecycleEmail.facts.plan"), value: personal(plan) },
      ]}
      cta={t("lifecycleEmail.paymentFailed.cta")}
    />
  );
};

PaymentFailed.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.paymentFailed.subject");
};

PaymentFailed.PreviewProps = {
  url: "http://localhost:3000/dashboard/billing",
  amount: "449.00 SAR",
  plan: "الاحترافية",
  locale: "ar",
};

export default PaymentFailed;
