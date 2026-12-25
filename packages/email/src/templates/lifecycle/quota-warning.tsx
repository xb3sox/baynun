import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.QUOTA_WARNING] &
  CommonEmailProps;

export const QuotaWarning = async ({
  url,
  kind,
  used,
  limit,
  resetsOn,
  hasHigherPlan,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });
  const whatStops = t(`lifecycleEmail.quotaWarning.${kind}.body`, {
    used,
    limit,
    date: resetsOn,
  });
  const howToContinue = hasHigherPlan
    ? t("lifecycleEmail.quotaNext.upgrade")
    : t("lifecycleEmail.quotaNext.highest");

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t(`lifecycleEmail.quotaWarning.${kind}.preview`)}
      heading={t(`lifecycleEmail.quotaWarning.${kind}.heading`)}
      body={`${whatStops} ${howToContinue}`}
      note={t("lifecycleEmail.quotaNext.inbox")}
      cta={
        hasHigherPlan
          ? t("lifecycleEmail.quotaNext.ctaUpgrade")
          : t("lifecycleEmail.quotaNext.ctaBilling")
      }
    />
  );
};

QuotaWarning.subject = async ({ kind, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t(`lifecycleEmail.quotaWarning.${kind}.subject`);
};

QuotaWarning.PreviewProps = {
  url: "http://localhost:3000/dashboard/billing",
  kind: "conversations",
  used: "40",
  limit: "50",
  resetsOn: "1 يناير 2027",
  hasHigherPlan: true,
  locale: "ar",
} satisfies Props;

export default QuotaWarning;
