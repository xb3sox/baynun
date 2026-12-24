/**
 * Monthly quota emails (#414, #1028). Owners and admins get one email when
 * the workspace reaches 80% of a monthly limit (AI credits or conversations,
 * whichever is closer) and one more at 100%. Each threshold is claimed in
 * `quota_notice` (unique per workspace, period and threshold) before it is
 * sent, so racing turns send it at most once, whichever limit they saw. The
 * period is the UTC month plus the limits, so a new month, and a plan or
 * credit change within one, starts with no claims. Credits at 100% have a claim
 * of their own: they stop every reply, also after an email that only new
 * conversations stopped. If every send fails, the claim is released so a
 * later turn retries.
 */
import { inArray } from "@workspace/db";
import { quotaNotice } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import { config as i18nConfig, formatDate } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import { marginPeriod } from "../admin/margins/calc";
import { creditPeriodEnd } from "./credits";
import { billingPageUrl, billingRecipients } from "./price-change";

import type { checkWorkspaceChatQuota } from "./entitlements";
import type { QuotaKind } from "@workspace/email";

/** Percent of the monthly limit that triggers an email, ascending. */
export const QUOTA_THRESHOLDS = [80, 100] as const;

export type QuotaThreshold = (typeof QUOTA_THRESHOLDS)[number];

interface QuotaEmail {
  to: string;
  locale: string;
  threshold: QuotaThreshold;
  variables: {
    url: string;
    kind: QuotaKind;
    used: string;
    limit: string;
    resetsOn: string;
    hasHigherPlan: boolean;
  };
}

export interface QuotaNoticeInput {
  workspaceId: string;
  /** The enforced check itself, so the email and the limit cannot differ. */
  quota: Pick<
    Awaited<ReturnType<typeof checkWorkspaceChatQuota>>,
    | "used"
    | "limit"
    | "conversationsUsed"
    | "conversationLimit"
    | "hasHigherPlan"
    | "checkedAt"
  >;
}

export interface QuotaNoticeDependencies {
  /** Defaults to the mail provider (`quota-warning` / `quota-reached`). */
  send?: (email: QuotaEmail) => Promise<void>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
}

/**
 * The claim's period: the UTC month `YYYY-MM` and the limits in force. An
 * owner who was warned and then upgraded must be warned again before the new
 * limit, so a changed limit starts its own claims.
 */
export const quotaPeriod = ({
  checkedAt,
  limit,
  conversationLimit,
}: Pick<
  QuotaNoticeInput["quota"],
  "checkedAt" | "limit" | "conversationLimit"
>) => `${marginPeriod(checkedAt)}:${limit}/${conversationLimit ?? "none"}`;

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

interface ReachedLimit {
  kind: QuotaKind;
  used: number;
  limit: number;
  threshold: QuotaThreshold;
}

/**
 * The limit an email is about: the one past the highest threshold, then the
 * one with the larger share used. When both are used up (or tie) it is the
 * credits: they stop every reply, conversations only the new ones.
 */
export function closestReachedLimit({
  used,
  limit,
  conversationsUsed,
  conversationLimit,
}: Pick<
  QuotaNoticeInput["quota"],
  "used" | "limit" | "conversationsUsed" | "conversationLimit"
>): ReachedLimit | null {
  const credits = reachedThreshold(used, limit);
  const conversations =
    conversationLimit === null
      ? null
      : reachedThreshold(conversationsUsed, conversationLimit);
  if (
    conversations &&
    conversationLimit !== null &&
    (!credits ||
      conversations > credits ||
      (conversations === credits &&
        credits < 100 &&
        conversationsUsed * limit > used * conversationLimit))
  ) {
    return {
      kind: "conversations",
      used: conversationsUsed,
      limit: conversationLimit,
      threshold: conversations,
    };
  }
  return credits ? { kind: "credits", used, limit, threshold: credits } : null;
}

const sendTemplate = ({ threshold, ...email }: QuotaEmail) =>
  sendEmail({
    ...email,
    template: threshold === 100 ? "quota-reached" : "quota-warning",
  });

/**
 * Emails the workspace's billing owners when usage has reached a threshold
 * not yet emailed this period. Crossing both at once sends only the 100%
 * email (and claims 80% too). Returns the threshold emailed, if any.
 */
export async function notifyQuotaThresholds(
  { workspaceId, quota }: QuotaNoticeInput,
  {
    send = sendTemplate,
    isConfigured = isEmailConfigured,
  }: QuotaNoticeDependencies = {},
): Promise<QuotaThreshold | null> {
  const reached = closestReachedLimit(quota);
  if (!reached) return null;
  const { kind, used, limit, threshold } = reached;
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

  const period = quotaPeriod(quota);
  // Used-up credits stop every reply, used-up conversations only new ones: an
  // owner told about the second must still hear about the first.
  const isEveryReplyStopped = kind === "credits" && threshold === 100;
  const claimed = await db
    .insert(quotaNotice)
    .values(
      QUOTA_THRESHOLDS.filter((t) => t <= threshold).map((t) => ({
        workspaceId,
        period: isEveryReplyStopped && t === 100 ? `${period}:credits` : period,
        threshold: t,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: quotaNotice.id, threshold: quotaNotice.threshold });
  if (!claimed.some((row) => row.threshold === threshold)) return null;

  const locale = i18nConfig.defaultLocale;
  const variables = {
    url,
    kind,
    used: used.toLocaleString("en-US"),
    limit: limit.toLocaleString("en-US"),
    resetsOn: formatDate(creditPeriodEnd(quota.checkedAt), locale, "UTC"),
    hasHigherPlan: quota.hasHigherPlan,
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
    inArray(
      quotaNotice.id,
      claimed.map((row) => row.id),
    ),
  );
  throw new Error(
    `[billing] quota ${threshold}% notice for ${workspaceId} not sent; claim released`,
    { cause: failures[0]!.reason },
  );
}
