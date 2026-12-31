import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { ltr } from "../../utils/personal";
import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.RENEWAL_NOTICE] &
  CommonEmailProps;

export const RenewalNotice = async ({
  url,
  amount,
  renewsOn,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.renewalNotice.preview")}
      heading={t("lifecycleEmail.renewalNotice.heading")}
      body={t("lifecycleEmail.renewalNotice.body")}
      facts={[
        { label: t("lifecycleEmail.facts.amountVat"), value: ltr(amount) },
        { label: t("lifecycleEmail.facts.endsOn"), value: renewsOn },
      ]}
      cta={t("lifecycleEmail.renewalNotice.cta")}
    />
  );
};

RenewalNotice.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.renewalNotice.subject");
};

RenewalNotice.PreviewProps = {
  url: "http://localhost:3000/dashboard/billing",
  amount: "1,713.50 SAR",
  renewsOn: "5 يناير 2027",
  locale: "ar",
};

export default RenewalNotice;
