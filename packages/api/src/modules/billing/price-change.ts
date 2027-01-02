/**
 * Renewal price-change notice (issue #379). A Moyasar renewal is priced from
 * the catalog when its invoice is issued (`leadMs` before the period ends),
 * so a catalog change reaches existing customers at their next renewal. The
 * renewal pass calls `notifyPriceChange` once, when it issues that invoice:
 * the workspace's billing owners are emailed the old and new price before
 * the new one can be paid.
 */
import { and, eq, inArray } from "@workspace/db";
import { member, organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import {
  config as i18nConfig,
  formatDate,
  isLocaleSupported,
} from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import type { RenewalPriceChange } from "@workspace/billing-web/moyasar";

/** Members who manage billing (billing `create`: owners and admins). */
export const BILLING_ROLES = ["owner", "admin"];

interface PriceChangeEmail {
  to: string;
  locale: string;
  variables: {
    url: string;
    previousAmount: string;
    amount: string;
    renewsOn: string;
  };
}

export interface PriceChangeDependencies {
  /** Defaults to the mail provider (`price-change` template). */
  send?: (email: PriceChangeEmail) => Promise<void>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
}

/** The public app URL; required in production by the startup guard. */
const appUrl = () => process.env.URL?.trim() || null;

/**
 * The workspace's billing settings page: the organization's (by slug), else
 * the personal workspace's. Unprefixed: the web proxy adds the locale.
 */
export async function billingPageUrl(
  referenceId: string,
): Promise<string | null> {
  const base = appUrl();
  if (!base) return null;
  const [org] = await db
    .select({ slug: organization.slug })
    .from(organization)
    .where(eq(organization.id, referenceId))
    .limit(1);
  const path = org
    ? `/dashboard/${encodeURIComponent(org.slug)}/settings/billing`
    : "/dashboard/settings/billing";
  return new URL(path, base).toString();
}

export interface BillingRecipient {
  to: string;
  locale: string;
}

/** The language of the person's account (#1128), else the default. */
const toRecipient = (row: {
  email: string;
  locale: string | null;
}): BillingRecipient => ({
  to: row.email,
  locale:
    row.locale && isLocaleSupported(row.locale)
      ? row.locale
      : i18nConfig.defaultLocale,
});

/** The people who pay for this workspace, each with their language. */
export async function billingRecipients(
  referenceId: string,
): Promise<BillingRecipient[]> {
  const owners = await db
    .select({ email: user.email, locale: user.locale })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, referenceId),
        inArray(member.role, BILLING_ROLES),
      ),
    );
  if (owners.length) return owners.map(toRecipient);
  // A personal workspace: the reference is the user.
  const self = await db
    .select({ email: user.email, locale: user.locale })
    .from(user)
    .where(eq(user.id, referenceId))
    .limit(1);
  return self.map(toRecipient);
}

/** Minor units as "1,099.00 SAR": Latin digits, LTR-safe in both locales. */
export const formatAmount = (minor: number, currency: string) =>
  `${Math.floor(minor / 100).toLocaleString("en-US")}.${String(minor % 100).padStart(2, "0")} ${currency}`;

const sendTemplate = async (email: PriceChangeEmail) => {
  await sendEmail({ ...email, template: "price-change" });
};

/**
 * Emails each billing owner of the workspace. Throws when a send fails, so
 * the renewal pass logs it; the renewal invoice stays issued.
 */
export async function notifyPriceChange(
  notice: RenewalPriceChange,
  {
    send = sendTemplate,
    isConfigured = isEmailConfigured,
  }: PriceChangeDependencies = {},
): Promise<void> {
  if (!isConfigured()) {
    logger.warn(
      `[billing] email is not configured; price change for ${notice.referenceId} not sent`,
    );
    return;
  }
  const url = (await billingPageUrl(notice.referenceId)) ?? notice.invoiceUrl;
  const amounts = {
    previousAmount: formatAmount(notice.previousAmount, notice.currency),
    amount: formatAmount(notice.amount, notice.currency),
  };
  for (const { to, locale } of await billingRecipients(notice.referenceId)) {
    const renewsOn = formatDate(notice.periodEndsAt, locale);
    await send({ to, locale, variables: { url, ...amounts, renewsOn } });
  }
}
