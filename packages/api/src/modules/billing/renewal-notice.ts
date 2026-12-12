/**
 * Annual renewal notice (issue #590). A year's renewal invoice is issued
 * `annualLeadMs` (7 days) before the year ends; the renewal pass calls
 * `notifyRenewalNotice` once, when it issues that invoice, so the billing
 * owners know the date and amount before anything can be charged.
 */
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import { config as i18nConfig, formatDate } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import {
  billingPageUrl,
  billingRecipients,
  formatAmount,
} from "./price-change";

import type { RenewalNotice } from "@workspace/billing-web/moyasar";

interface RenewalNoticeEmail {
  to: string;
  locale: string;
  variables: { url: string; amount: string; renewsOn: string };
}

export interface RenewalNoticeDependencies {
  /** Defaults to the mail provider (`renewal-notice` template). */
  send?: (email: RenewalNoticeEmail) => Promise<void>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
}

const sendTemplate = async (email: RenewalNoticeEmail) => {
  await sendEmail({ ...email, template: "renewal-notice" });
};

/**
 * Emails each billing owner of the workspace. Throws when a send fails, so
 * the renewal pass logs it; the renewal invoice stays issued.
 */
export async function notifyRenewalNotice(
  notice: RenewalNotice,
  {
    send = sendTemplate,
    isConfigured = isEmailConfigured,
  }: RenewalNoticeDependencies = {},
): Promise<void> {
  if (!isConfigured()) {
    logger.warn(
      `[billing] email is not configured; renewal notice for ${notice.referenceId} not sent`,
    );
    return;
  }
  const url = (await billingPageUrl(notice.referenceId)) ?? notice.invoiceUrl;
  const locale = i18nConfig.defaultLocale;
  const variables = {
    url,
    amount: formatAmount(notice.amount, notice.currency),
    renewsOn: formatDate(notice.periodEndsAt, locale),
  };
  for (const to of await billingRecipients(notice.referenceId)) {
    await send({ to, locale, variables });
  }
}
