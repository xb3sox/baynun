/**
 * Trial-ending email (#1065): about 3 days before a workspace's trial ends,
 * its owners and admins get one email, each in their own language, with the
 * date and what changes on the Free plan. A workspace that ever had a plan
 * (paying now, canceled or refunded) gets none. Each trial is claimed once
 * in `quota_notice` before its send, so two workers never send it twice. The
 * claim is released for the next pass only when the mail server surely
 * refused every email.
 */
import {
  and,
  asc,
  eq,
  gt,
  inArray,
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

import type { EmailVariables } from "@workspace/email";

/** The email goes out this many days before the trial ends. */
export const TRIAL_ENDING_DAYS = 3;
/** Trials read per pass. */
const BATCH_SIZE = 50;

export interface TrialEndingEmail {
  to: string;
  locale: string;
  template: typeof EmailTemplate.TRIAL_ENDING;
  variables: EmailVariables[typeof EmailTemplate.TRIAL_ENDING];
}

export interface TrialEndingPassOptions {
  now?: Date;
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

/** The claim's period: a trial is known by its end. */
const periodOf = (trialEndsAt: Date) => `trial:${trialEndsAt.toISOString()}`;

/** Trials in their last days whose workspace never had a plan. */
const isDue = (now: Date) =>
  and(
    gt(organization.trialEndsAt, now),
    lte(
      organization.trialEndsAt,
      new Date(now.getTime() + TRIAL_ENDING_DAYS * 24 * 60 * 60 * 1000),
    ),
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
          ),
        ),
    ),
  );

/** Owners and admins who can sign in, as for the handoff emails. */
const recipientsOf = (workspaceId: string) =>
  db
    .select({
      email: user.email,
      inboxLanguage: member.inboxLanguage,
      reportLocale: member.weeklyReportLocale,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        inArray(member.role, BILLING_ROLES),
        eq(user.emailVerified, true),
        sql`coalesce(${user.isAnonymous}, false) = false`,
        sql`coalesce(${user.banned}, false) = false`,
      ),
    );

const sendTemplate = (email: TrialEndingEmail) => sendEmail(email);

/** One pass. Nothing is claimed while email or the app URL is not set up. */
export const runTrialEndingPass = async ({
  now = new Date(),
  send = sendTemplate,
  isConfigured = isEmailConfigured,
  workspaceIds,
}: TrialEndingPassOptions = {}): Promise<TrialEndingPassResult> => {
  const result: TrialEndingPassResult = { sent: 0, skipped: 0, failed: 0 };
  if (!isConfigured() || !process.env.URL?.trim()) {
    logger.warn("[billing] email or URL not set; trial-ending emails wait");
    return result;
  }

  const due = await db
    .select({ id: organization.id })
    .from(organization)
    .where(
      and(
        isDue(now),
        notExists(
          db
            .select({ id: quotaNotice.id })
            .from(quotaNotice)
            .where(
              and(
                eq(quotaNotice.workspaceId, organization.id),
                eq(
                  quotaNotice.period,
                  sql`'trial:' || to_char(${organization.trialEndsAt}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
                ),
              ),
            ),
        ),
        workspaceIds ? inArray(organization.id, workspaceIds) : undefined,
      ),
    )
    .orderBy(asc(organization.trialEndsAt))
    .limit(BATCH_SIZE);

  for (const { id } of due) {
    // Read again: the owner may have paid, or the trial ended, meanwhile.
    const [workspace] = await db
      .select({
        trialEndsAt: organization.trialEndsAt,
        timeZone: organization.timeZone,
      })
      .from(organization)
      .where(and(eq(organization.id, id), isDue(now)))
      .limit(1);
    if (!workspace?.trialEndsAt) continue;
    const { trialEndsAt, timeZone } = workspace;

    const [claimed] = await db
      .insert(quotaNotice)
      .values({
        workspaceId: id,
        period: periodOf(trialEndsAt),
        threshold: TRIAL_ENDING_DAYS,
      })
      .onConflictDoNothing()
      .returning({ id: quotaNotice.id });
    if (!claimed) continue;

    const url = await billingPageUrl(id);
    const recipients = await recipientsOf(id);
    if (!url || !recipients.length) {
      result.skipped += 1;
      continue;
    }

    let refused = 0;
    let failures = 0;
    for (const recipient of recipients) {
      const locale = memberEmailLocale(recipient);
      try {
        await send({
          to: recipient.email,
          locale,
          template: EmailTemplate.TRIAL_ENDING,
          variables: {
            url,
            endsOn: formatDate(trialEndsAt, locale, timeZone),
          },
        });
      } catch (error) {
        failures += 1;
        if (isRefused(error)) refused += 1;
      }
    }
    if (failures) {
      // Counts only: a mail error can hold the address.
      logger.error(
        { workspaceId: id, failures, refused, recipients: recipients.length },
        "[billing] trial-ending email failed",
      );
    }
    if (failures < recipients.length) {
      result.sent += 1;
      continue;
    }
    result.failed += 1;
    if (refused === recipients.length) {
      await db.delete(quotaNotice).where(eq(quotaNotice.id, claimed.id));
    }
  }
  return result;
};
