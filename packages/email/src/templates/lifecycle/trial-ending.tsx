import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { unbroken } from "../../utils/personal";
import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.TRIAL_ENDING] &
  CommonEmailProps;

export const TrialEnding = async ({ url, endsOn, locale }: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.trialEnding.preview")}
      heading={t("lifecycleEmail.trialEnding.heading", {
        date: unbroken(endsOn),
      })}
      body={t("lifecycleEmail.trialEnding.body")}
      cta={t("lifecycleEmail.trialEnding.cta")}
    />
  );
};

TrialEnding.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.trialEnding.subject");
};

TrialEnding.PreviewProps = {
  url: "http://localhost:3000/dashboard/billing",
  endsOn: "12 يناير 2030",
  locale: "ar",
};

export default TrialEnding;
