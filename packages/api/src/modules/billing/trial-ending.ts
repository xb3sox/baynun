/**
 * Trial-ending email (#1065): about 3 days before a workspace's trial ends,
 * its owners and admins get one email, each in their own language, with the
 * date and what changes on the Free plan. A workspace that ever had a plan
 * (paying now, canceled or refunded) gets none. Each email is claimed in
 * `quota_notice` before its send, so two workers never send it twice. The
 * claim is released only when the mail server surely refused that address,
 * which then waits behind the others, or when the trial was extended.
 */
import { config } from "@workspace/billing";
import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  like,
  lte,
  ne,
  notExists,
  notInArray,
  sql,
} from "@workspace/db";
import {
  customer,
  member,
  order,
  organization,
  quotaNotice,
  subscription,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import { formatDate } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import { isRefused } from "../channels/email/outbound";
import { DEMO_WORKSPACE_ID } from "../demo/config";
import { memberEmailLocale } from "../escalation/waiting-email";
import { BILLING_ROLES, billingPageUrl } from "./price-change";

import type { SQL } from "@workspace/db";
import type { EmailVariables } from "@workspace/email";

/** The email goes out this many days before the trial ends. */
export const TRIAL_ENDING_DAYS = 3;
/** Emails per pass. */
const BATCH_SIZE = 50;

export interface TrialEndingEmail {
  to: string;
  locale: string;
  template: typeof EmailTemplate.TRIAL_ENDING;
  variables: EmailVariables[typeof EmailTemplate.TRIAL_ENDING];
}

export interface TrialEndingPassOptions {
  /** The current time, read again for each owner. */
  clock?: () => Date;
  /** Defaults to the mail provider. */
  send?: (email: TrialEndingEmail) => Promise<unknown>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
  /** Only these workspaces (tests on a shared database). */
  workspaceIds?: string[];
}

export interface TrialEndingPassResult {
  sent: number;
  skipped: number;
  failed: number;
}

const HOUR = 60 * 60 * 1000;
const WINDOW = TRIAL_ENDING_DAYS * 24 * HOUR;
/** An end this far outside the window is an extension, not a small move. */
const EXTENDED = WINDOW + 24 * HOUR;
const CLAIM_PREFIX = "trial:";
/** `threshold` of the row that keeps when an address was last refused. */
const REFUSED = 0;

/** One claim per person and workspace, so a refused address is retried alone. */
const claimPeriodOf = (userId: string) => `${CLAIM_PREFIX}${userId}`;

/** Trials in their last days whose workspace never had a plan. */
const isDue = (now: Date) =>
  and(
    gt(organization.trialEndsAt, now),
    lte(organization.trialEndsAt, new Date(now.getTime() + WINDOW)),
    ne(organization.id, DEMO_WORKSPACE_ID),
    notExists(
      db
        .select({ id: subscription.id })
        .from(subscription)
        .innerJoin(customer, eq(customer.id, subscription.customerId))
        .where(
          and(
            eq(customer.referenceId, organization.id),
            // A checkout that was never paid is no plan.
            notInArray(subscription.status, [
              "incomplete",
              "incomplete_expired",
            ]),
          ),
        ),
    ),
    notExists(
      db
        .select({ id: order.id })
        .from(order)
        .innerJoin(customer, eq(customer.id, order.customerId))
        .where(
          and(
            eq(customer.referenceId, organization.id),
            inArray(order.status, ["succeeded", "refunded"]),
            // A top-up pack (#412) is not a plan purchase.
            notInArray(
              order.variantId,
              config.topUpPacks.map(({ id }) => id),
            ),
          ),
        ),
    ),
  );

/**
 * Owners and admins of a due trial who can sign in, as for the handoff
 * emails, and were not emailed yet. Refused addresses come last, the one
 * tried longest ago first, so they never hold up the others.
 */
const listDue = (now: Date, only?: SQL) =>
  db
    .select({
      workspaceId: organization.id,
      timeZone: organization.timeZone,
      trialEndsAt: organization.trialEndsAt,
      userId: user.id,
      email: user.email,
      accountLocale: user.locale,
      inboxLanguage: member.inboxLanguage,
      reportLocale: member.weeklyReportLocale,
    })
    .from(organization)
    .innerJoin(member, eq(member.organizationId, organization.id))
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(
      quotaNotice,
      and(
        eq(quotaNotice.workspaceId, organization.id),
        eq(quotaNotice.period, sql`${CLAIM_PREFIX} || ${user.id}`),
        eq(quotaNotice.threshold, REFUSED),
      ),
    )
    .where(
      and(
        isDue(now),
        inArray(member.role, BILLING_ROLES),
        eq(user.emailVerified, true),
        sql`coalesce(${user.isAnonymous}, false) = false`,
        sql`coalesce(${user.banned}, false) = false`,
        notExists(
          db
            .select({ id: quotaNotice.id })
            .from(quotaNotice)
            .where(
              and(
                eq(quotaNotice.workspaceId, organization.id),
                eq(quotaNotice.period, sql`${CLAIM_PREFIX} || ${user.id}`),
                eq(quotaNotice.threshold, TRIAL_ENDING_DAYS),
              ),
            ),
        ),
        only,
      ),
    )
    .orderBy(
      sql`${quotaNotice.createdAt} asc nulls first`,
      asc(organization.trialEndsAt),
    )
    .limit(BATCH_SIZE);

/**
 * Forgets the emails of a trial that was since extended: it is told again
 * near its new end. An end that moved by hours keeps its claims.
 */
const releaseExtended = (now: Date, workspaceIds?: string[]) =>
  db.delete(quotaNotice).where(
    and(
      like(quotaNotice.period, `${CLAIM_PREFIX}%`),
      exists(
        db
          .select({ id: organization.id })
          .from(organization)
          .where(
            and(
              eq(organization.id, quotaNotice.workspaceId),
              gt(organization.trialEndsAt, new Date(now.getTime() + EXTENDED)),
            ),
          ),
      ),
      workspaceIds ? inArray(quotaNotice.workspaceId, workspaceIds) : undefined,
    ),
  );

const sendTemplate = (email: TrialEndingEmail) => sendEmail(email);

/** One pass. Nothing is claimed while email or the app URL is not set up. */
export const runTrialEndingPass = async ({
  clock = () => new Date(),
  send = sendTemplate,
  isConfigured = isEmailConfigured,
  workspaceIds,
}: TrialEndingPassOptions = {}): Promise<TrialEndingPassResult> => {
  const result: TrialEndingPassResult = { sent: 0, skipped: 0, failed: 0 };
  if (!isConfigured() || !process.env.URL?.trim()) {
    logger.warn("[billing] email or URL not set; trial-ending emails wait");
    return result;
  }

  const start = clock();
  await releaseExtended(start, workspaceIds);
  const due = await listDue(
    start,
    workspaceIds ? inArray(organization.id, workspaceIds) : undefined,
  );

  for (const { workspaceId, userId } of due) {
    // Read again: the owner may have paid, or the trial ended, meanwhile.
    const now = clock();
    const [recipient] = await listDue(
      now,
      and(eq(organization.id, workspaceId), eq(user.id, userId)),
    );
    const url = await billingPageUrl(workspaceId);
    if (!recipient?.trialEndsAt || !url) {
      result.skipped += 1;
      continue;
    }

    const [claimed] = await db
      .insert(quotaNotice)
      .values({
        workspaceId,
        period: claimPeriodOf(userId),
        threshold: TRIAL_ENDING_DAYS,
      })
      .onConflictDoNothing()
      .returning({ id: quotaNotice.id });
    if (!claimed) continue;

    const locale = memberEmailLocale(recipient);
    try {
      await send({
        to: recipient.email,
        locale,
        template: EmailTemplate.TRIAL_ENDING,
        variables: {
          url,
          endsOn: formatDate(recipient.trialEndsAt, locale, recipient.timeZone),
        },
      });
      result.sent += 1;
    } catch (error) {
      result.failed += 1;
      const isRetried = isRefused(error);
      // No error text: a mail error can hold the address.
      logger.error(
        { workspaceId, isRetried },
        "[billing] trial-ending email failed",
      );
      if (isRetried) {
        await db
          .insert(quotaNotice)
          .values({
            workspaceId,
            period: claimPeriodOf(userId),
            threshold: REFUSED,
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: [
              quotaNotice.workspaceId,
              quotaNotice.period,
              quotaNotice.threshold,
            ],
            set: { createdAt: now },
          });
        await db.delete(quotaNotice).where(eq(quotaNotice.id, claimed.id));
      }
    }
  }
  return result;
};
