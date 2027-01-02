import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { ltr, personal } from "../../utils/personal";
import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.PAYMENT_RECEIPT] &
  CommonEmailProps;

export const PaymentReceipt = async ({
  url,
  amount,
  plan,
  paidOn,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.paymentReceipt.preview", { plan })}
      heading={t("lifecycleEmail.paymentReceipt.heading")}
      body={t("lifecycleEmail.paymentReceipt.body")}
      facts={[
        { label: t("lifecycleEmail.facts.amount"), value: ltr(amount) },
        { label: t("lifecycleEmail.facts.plan"), value: personal(plan) },
        { label: t("lifecycleEmail.facts.date"), value: paidOn },
      ]}
      cta={t("lifecycleEmail.paymentReceipt.cta")}
    />
  );
};

PaymentReceipt.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.paymentReceipt.subject");
};

PaymentReceipt.PreviewProps = {
  url: "http://localhost:3000/dashboard/billing",
  amount: "449.00 SAR",
  plan: "الاحترافية",
  paidOn: "5 ديسمبر 2026",
  locale: "ar",
};

export default PaymentReceipt;
