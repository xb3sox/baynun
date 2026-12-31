import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { ltr } from "../../utils/personal";
import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.PRICE_CHANGE] &
  CommonEmailProps;

export const PriceChange = async ({
  url,
  previousAmount,
  amount,
  renewsOn,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.priceChange.preview")}
      heading={t("lifecycleEmail.priceChange.heading")}
      body={t("lifecycleEmail.priceChange.body")}
      facts={[
        { label: t("lifecycleEmail.facts.newPrice"), value: ltr(amount) },
        {
          label: t("lifecycleEmail.facts.currentPrice"),
          value: ltr(previousAmount),
        },
        { label: t("lifecycleEmail.facts.renewsOn"), value: renewsOn },
      ]}
      cta={t("lifecycleEmail.priceChange.cta")}
    />
  );
};

PriceChange.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.priceChange.subject");
};

PriceChange.PreviewProps = {
  url: "http://localhost:3000/dashboard/billing",
  previousAmount: "89.00 SAR",
  amount: "99.00 SAR",
  renewsOn: "5 يناير 2027",
  locale: "ar",
};

export default PriceChange;
