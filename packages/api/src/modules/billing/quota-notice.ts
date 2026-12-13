/**
 * Monthly quota emails (#414). Owners and admins get one email when the
 * workspace reaches 80% of its monthly AI quota and one more at 100%. Each
 * threshold is claimed in `quota_notice` (unique per workspace, UTC month
 * and threshold) before it is sent, so racing turns send it at most once,
 * and a new UTC month starts with no claims. If every send fails, the claim
 * is released so a later turn retries.
 */
import { and, eq, inArray } from "@workspace/db";
import { quotaNotice } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import { config as i18nConfig } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import { billingPageUrl, billingRecipients } from "./price-change";

/** Percent of the monthly limit that triggers an email, ascending. */
export const QUOTA_THRESHOLDS = [80, 100] as const;

export type QuotaThreshold = (typeof QUOTA_THRESHOLDS)[number];

interface QuotaEmail {
  to: string;
  locale: string;
  threshold: QuotaThreshold;
  variables: { url: string; used: string; limit: string };
}

export interface QuotaNoticeInput {
  workspaceId: string;
  /** Credits used this UTC month (`countMonthlyAgentCredits`). */
  used: number;
  /** The enforced monthly limit (plan allowance + active credits). */
  limit: number;
  now?: Date;
}

export interface QuotaNoticeDependencies {
  /** Defaults to the mail provider (`quota-warning` / `quota-reached`). */
  send?: (email: QuotaEmail) => Promise<void>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
}

/** The UTC month `at` falls in, as `YYYY-MM`: the quota period key. */
export const quotaPeriod = (at: Date) =>
  `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;

/** The highest threshold `used` has reached, or null below the first. */
export function reachedThreshold(
  used: number,
  limit: number,
): QuotaThreshold | null {
  if (limit <= 0) return null;
  let reached: QuotaThreshold | null = null;
  for (const threshold of QUOTA_THRESHOLDS) {
    if (used * 100 >= limit * threshold) reached = threshold;
  }
  return reached;
}

const sendTemplate = async ({ threshold, ...email }: QuotaEmail) => {
  if (threshold === 100) {
    await sendEmail({
      to: email.to,
      locale: email.locale,
      template: "quota-reached",
      variables: { url: email.variables.url },
    });
    return;
  }
  await sendEmail({ ...email, template: "quota-warning" });
};

/**
 * Emails the workspace's billing owners when usage has reached a threshold
 * not yet emailed this UTC month. Crossing both at once sends only the 100%
 * email (and claims 80% too). Returns the threshold emailed, if any.
 */
export async function notifyQuotaThresholds(
  { workspaceId, used, limit, now = new Date() }: QuotaNoticeInput,
  {
    send = sendTemplate,
    isConfigured = isEmailConfigured,
  }: QuotaNoticeDependencies = {},
): Promise<QuotaThreshold | null> {
  const threshold = reachedThreshold(used, limit);
  if (!threshold) return null;
  if (!isConfigured()) {
    logger.warn(
      `[billing] email is not configured; quota ${threshold}% notice for ${workspaceId} not sent`,
    );
    return null;
  }
  const url = await billingPageUrl(workspaceId);
  if (!url) {
    logger.warn(
      `[billing] URL is not set; quota ${threshold}% notice for ${workspaceId} not sent`,
    );
    return null;
  }

  const period = quotaPeriod(now);
  const claimed = await db
    .insert(quotaNotice)
    .values(
      QUOTA_THRESHOLDS.filter((t) => t <= threshold).map((t) => ({
        workspaceId,
        period,
        threshold: t,
      })),
    )
    .onConflictDoNothing()
    .returning({ threshold: quotaNotice.threshold });
  if (!claimed.some((row) => row.threshold === threshold)) return null;

  const locale = i18nConfig.defaultLocale;
  const variables = {
    url,
    used: used.toLocaleString("en-US"),
    limit: limit.toLocaleString("en-US"),
  };
  const recipients = await billingRecipients(workspaceId);
  const results = await Promise.allSettled(
    recipients.map((to) => send({ to, locale, threshold, variables })),
  );
  const failures = results.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failures.length === 0) return threshold;
  if (failures.length < results.length) {
    logger.error(
      `[billing] quota ${threshold}% notice for ${workspaceId} failed for ${failures.length} of ${results.length} recipients`,
      failures.map((failure) => failure.reason),
    );
    return threshold;
  }

  await db.delete(quotaNotice).where(
    and(
      eq(quotaNotice.workspaceId, workspaceId),
      eq(quotaNotice.period, period),
      inArray(
        quotaNotice.threshold,
        claimed.map((row) => row.threshold),
      ),
    ),
  );
  throw new Error(
    `[billing] quota ${threshold}% notice for ${workspaceId} not sent; claim released`,
    { cause: failures[0]!.reason },
  );
}
