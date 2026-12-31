import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { ltr } from "../../utils/personal";
import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.RENEWAL_OVERDUE] &
  CommonEmailProps;

/** Dunning notice for an unpaid renewal (days 0, 3 and 6, issue #670). */
export const RenewalOverdue = async ({
  url,
  amount,
  downgradesOn,
  stage,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });
  const isFinal = stage === "final";

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={
        isFinal
          ? t("lifecycleEmail.renewalOverdue.finalPreview")
          : t("lifecycleEmail.renewalOverdue.preview")
      }
      heading={
        isFinal
          ? t("lifecycleEmail.renewalOverdue.finalHeading")
          : t("lifecycleEmail.renewalOverdue.heading")
      }
      body={t("lifecycleEmail.renewalOverdue.body")}
      facts={[
        { label: t("lifecycleEmail.facts.amountDue"), value: ltr(amount) },
        { label: t("lifecycleEmail.facts.payBefore"), value: downgradesOn },
      ]}
      cta={t("lifecycleEmail.renewalOverdue.cta")}
    />
  );
};

RenewalOverdue.subject = async ({ stage, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t(SUBJECT_KEYS[stage]);
};

RenewalOverdue.PreviewProps = {
  url: "http://localhost:3000/dashboard/billing",
  amount: "99.00 SAR",
  downgradesOn: "12 يناير 2027",
  stage: "first",
  locale: "ar",
} satisfies Props;

const SUBJECT_KEYS = {
  first: "lifecycleEmail.renewalOverdue.subject",
  reminder: "lifecycleEmail.renewalOverdue.reminderSubject",
  final: "lifecycleEmail.renewalOverdue.finalSubject",
} as const;

export default RenewalOverdue;
