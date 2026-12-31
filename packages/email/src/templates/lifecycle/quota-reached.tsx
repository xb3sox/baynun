import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.QUOTA_REACHED] &
  CommonEmailProps;

export const QuotaReached = async ({
  url,
  kind,
  used,
  limit,
  resetsOn,
  hasHigherPlan,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t(`lifecycleEmail.quotaReached.${kind}.preview`)}
      heading={t(`lifecycleEmail.quotaReached.${kind}.heading`)}
      body={t(`lifecycleEmail.quotaReached.${kind}.body`)}
      facts={[
        {
          label: t(`lifecycleEmail.facts.used.${kind}`),
          value: t("lifecycleEmail.facts.used.value", { used, limit }),
        },
        { label: t("lifecycleEmail.facts.resetsOn"), value: resetsOn },
      ]}
      next={
        hasHigherPlan
          ? t("lifecycleEmail.quotaNext.upgrade")
          : t("lifecycleEmail.quotaNext.highest")
      }
      note={t("lifecycleEmail.quotaNext.inbox")}
      cta={
        hasHigherPlan
          ? t("lifecycleEmail.quotaNext.ctaUpgrade")
          : t("lifecycleEmail.quotaNext.ctaBilling")
      }
    />
  );
};

QuotaReached.subject = async ({ kind, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t(`lifecycleEmail.quotaReached.${kind}.subject`);
};

QuotaReached.PreviewProps = {
  url: "http://localhost:3000/dashboard/billing",
  kind: "conversations",
  used: "50",
  limit: "50",
  resetsOn: "1 يناير 2027",
  hasHigherPlan: true,
  locale: "ar",
} satisfies Props;

export default QuotaReached;
