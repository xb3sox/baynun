import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { LifecycleEmail } from "./_components/lifecycle-email";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.WAITLIST_CONFIRM] &
  CommonEmailProps;

type Kind = "confirm" | "invite" | "launch";

/**
 * Waitlist emails (issue #582): the double opt-in confirmation, the beta
 * invite and the launch announcement. Each carries one action and an
 * unsubscribe link.
 */
const waitlistEmail = (kind: Kind) => {
  const key = `lifecycleEmail.waitlist.${kind}` as const;

  const Template = async ({ url, unsubscribeUrl, locale }: Props) => {
    const { t, i18n } = await getTranslation({ locale, ns: "common" });

    return (
      <LifecycleEmail
        locale={i18n.language}
        url={url}
        preview={t(`${key}.preview`)}
        heading={t(`${key}.heading`)}
        body={t(`${key}.body`)}
        note={t(`${key}.note`)}
        cta={t(`${key}.cta`)}
        unsubscribe={{
          url: unsubscribeUrl,
          label: t("lifecycleEmail.waitlist.unsubscribe"),
        }}
      />
    );
  };

  Template.subject = async ({ locale }: CommonEmailProps) => {
    const { t } = await getTranslation({ locale, ns: "common" });
    return t(`${key}.subject`);
  };

  Template.PreviewProps = {
    url: "http://localhost:3000/ar/waitlist/confirm?id=abc&token=def",
    unsubscribeUrl:
      "http://localhost:3000/ar/waitlist/unsubscribe?id=abc&token=ghi",
    locale: "ar",
  };

  return Template;
};

export const WaitlistConfirm = waitlistEmail("confirm");
export const WaitlistInvite = waitlistEmail("invite");
export const WaitlistLaunch = waitlistEmail("launch");
