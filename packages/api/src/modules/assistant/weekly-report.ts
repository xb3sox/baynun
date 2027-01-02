/**
 * The weekly email report (issue #512), run by the worker: every owner and
 * admin who has not turned it off gets last week's numbers for each of
 * their workspaces (volume, resolution rate, handoffs, unanswered answers,
 * top topics), in the language they chose (else the default locale).
 *
 * Weeks are UTC and start on Sunday (the Saudi work week). A week's report
 * goes out from REPORT_SEND_HOUR_UTC on Sunday, for REPORT_SEND_WINDOW_MS:
 * a worker that was down for days sends no stale report. Each recipient is
 * claimed (`member.weekly_report_week`, SKIP LOCKED) before the email is
 * sent, so several workers send it once. A failed send is retried later in
 * the window, after a pause that doubles each time, at most
 * WEEKLY_REPORT_MAX_ATTEMPTS times; recipients not tried yet go first, so
 * an address that keeps failing never holds up the others. No model call:
 * the numbers come from the same queries as Analytics.
 */
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "@workspace/db";
import { member, organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import { config as i18nConfig } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import { getWorkspaceReport } from "./report";

import type { WorkspaceReport } from "./report";
import type { EmailVariables } from "@workspace/email";

const DAY_MS = 24 * 60 * 60 * 1000;
/** 08:00 in Riyadh. */
export const REPORT_SEND_HOUR_UTC = 5;
export const REPORT_SEND_WINDOW_MS = 3 * DAY_MS;
export const WEEKLY_REPORT_BATCH_SIZE = 20;
/** Sends tried per recipient and week; the pause doubles after each. */
export const WEEKLY_REPORT_MAX_ATTEMPTS = 5;
export const WEEKLY_REPORT_RETRY_MS = 60 * 60 * 1000;
const REPORT_ROLES = ["owner", "admin"];
const REPORT_TOPICS = 5;
const LOCALES = ["ar", "en"] as const;

type ReportLocale = (typeof LOCALES)[number];
type WeeklyReportVariables = EmailVariables["weekly-report"];

export interface WeeklyReportEmail {
  to: string;
  locale: ReportLocale;
  variables: WeeklyReportVariables;
}

export interface WeeklyReportDependencies {
  /** Defaults to the mail provider (`weekly-report` template). */
  send?: (email: WeeklyReportEmail) => Promise<void>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
  /** The app's public URL; defaults to `URL`. */
  appUrl?: string | null;
}

export interface WeeklyReportPassResult {
  claimed: number;
  sent: number;
  failed: number;
}

/**
 * A full batch may leave more recipients due: run the next pass at once,
 * unless every send failed (the mail provider is likely down).
 */
export function isFullWeeklyReportPass(
  result: WeeklyReportPassResult,
  batchSize = WEEKLY_REPORT_BATCH_SIZE,
): boolean {
  return result.claimed >= batchSize && result.failed < result.claimed;
}

/**
 * The week reported at `now`: [from, until), where `until` is this week's
 * Sunday 00:00 UTC; `due` while its send window is open.
 */
export function reportWeek(now: Date) {
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const until = new Date(today - now.getUTCDay() * DAY_MS);
  const from = new Date(until.getTime() - 7 * DAY_MS);
  const opensAt = until.getTime() + REPORT_SEND_HOUR_UTC * 60 * 60 * 1000;
  const due =
    now.getTime() >= opensAt &&
    now.getTime() < until.getTime() + REPORT_SEND_WINDOW_MS;
  return {
    from,
    until,
    previousFrom: new Date(from.getTime() - 7 * DAY_MS),
    due,
  };
}

/** Latin digits and Gregorian dates in both languages (docs/BRAND.md §7.2). */
const intlLocale = (locale: ReportLocale) =>
  `${locale === "ar" ? "ar-SA" : "en-GB"}-u-nu-latn-ca-gregory`;

const formatNumber = (value: number, locale: ReportLocale) =>
  new Intl.NumberFormat(intlLocale(locale)).format(value);

/** "29 November - 5 December 2026", last day included, ASCII hyphen. */
export function formatReportPeriod(
  from: Date,
  until: Date,
  locale: ReportLocale,
): string {
  const lastDay = new Date(until.getTime() - DAY_MS);
  return new Intl.DateTimeFormat(intlLocale(locale), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  })
    .formatRange(from, lastDay)
    .replace(/\s*[\u2013\u2014]\s*/gu, " - ");
}

export function weeklyReportVariables(input: {
  report: WorkspaceReport;
  previous: WorkspaceReport;
  workspace: string;
  url: string;
  settingsUrl: string;
  locale: ReportLocale;
}): WeeklyReportVariables {
  const { report, locale } = input;
  const count = (value: number) => formatNumber(value, locale);
  const rates = ({
    resolutionRate,
    handedOff,
    unanswered,
  }: WorkspaceReport) => ({
    resolutionRate:
      resolutionRate === null
        ? ""
        : `${formatNumber(Math.round(resolutionRate * 100), locale)}%`,
    handedOff: count(handedOff),
    unanswered: count(unanswered),
  });
  return {
    url: input.url,
    settingsUrl: input.settingsUrl,
    workspace: input.workspace,
    period: formatReportPeriod(report.from, report.until, locale),
    conversations: count(report.conversations),
    previousConversations: count(input.previous.conversations),
    ...rates(report),
    previous: rates(input.previous),
    topics: report.topTopics
      .slice(0, REPORT_TOPICS)
      .map((row) => `${row.topic} (${count(row.conversations)})`),
  };
}

const sendTemplate = async (email: WeeklyReportEmail) => {
  await sendEmail({ ...email, template: "weekly-report" });
};

interface ClaimedRecipient {
  memberId: string;
  workspaceId: string;
  /** This week's failed sends before this one. */
  failures: number;
  locale: ReportLocale;
  email: string;
}

const asLocale = (value: string | null | undefined): ReportLocale =>
  LOCALES.find((locale) => locale === value) ??
  LOCALES.find((locale) => locale === i18nConfig.defaultLocale) ??
  "ar";

/**
 * Claims recipients still due this week's report: those not sent it yet
 * first, then failed sends whose pause is over.
 */
async function claimRecipients(
  until: Date,
  now: Date,
  options: { workspaceId?: string; batchSize?: number },
): Promise<ClaimedRecipient[]> {
  const isRetry = eq(member.weeklyReportWeek, until);
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        memberId: member.id,
        workspaceId: member.organizationId,
        isRetry: sql<boolean>`coalesce(${isRetry}, false)`,
        failures: member.weeklyReportFailures,
        locale: member.weeklyReportLocale,
        email: user.email,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(
          options.workspaceId
            ? eq(member.organizationId, options.workspaceId)
            : undefined,
          inArray(member.role, REPORT_ROLES),
          eq(member.weeklyReportEnabled, true),
          or(
            isNull(member.weeklyReportWeek),
            lt(member.weeklyReportWeek, until),
            and(isRetry, lte(member.weeklyReportRetryAt, now)),
          ),
          // A banned account gets no workspace mail.
          or(isNull(user.banned), ne(user.banned, true)),
        ),
      )
      .orderBy(sql`coalesce(${isRetry}, false)`, asc(member.id))
      .limit(options.batchSize ?? WEEKLY_REPORT_BATCH_SIZE)
      .for("update", { of: member, skipLocked: true });
    if (rows.length === 0) return [];
    await tx
      .update(member)
      .set({
        weeklyReportWeek: until,
        weeklyReportRetryAt: null,
        // A new week starts with no failures.
        weeklyReportFailures: sql`case when ${isRetry} then ${member.weeklyReportFailures} else 0 end`,
      })
      .where(
        inArray(
          member.id,
          rows.map((row) => row.memberId),
        ),
      );
    return rows.map(({ isRetry: retry, ...row }) => ({
      ...row,
      failures: retry ? row.failures : 0,
      locale: asLocale(row.locale),
    }));
  });
}

/**
 * A failed send: retried after a pause that doubles each time, or, after
 * WEEKLY_REPORT_MAX_ATTEMPTS, not this week (the claim stays).
 */
async function recordFailure(
  recipient: ClaimedRecipient,
  until: Date,
  now: Date,
) {
  const failures = recipient.failures + 1;
  await db
    .update(member)
    .set({
      weeklyReportFailures: failures,
      weeklyReportRetryAt:
        failures >= WEEKLY_REPORT_MAX_ATTEMPTS
          ? null
          : new Date(
              now.getTime() + WEEKLY_REPORT_RETRY_MS * 2 ** (failures - 1),
            ),
    })
    .where(
      and(
        eq(member.id, recipient.memberId),
        eq(member.weeklyReportWeek, until),
      ),
    );
}

/** One pass: claims a batch of due recipients and emails each report. */
export async function sendDueWeeklyReports(
  options: { now?: Date; workspaceId?: string; batchSize?: number } = {},
  deps: WeeklyReportDependencies = {},
): Promise<WeeklyReportPassResult> {
  const result: WeeklyReportPassResult = { claimed: 0, sent: 0, failed: 0 };
  if (!(deps.isConfigured ?? isEmailConfigured)()) return result;
  const base =
    deps.appUrl === undefined ? process.env.URL?.trim() || null : deps.appUrl;
  if (!base) return result;
  const now = options.now ?? new Date();
  const week = reportWeek(now);
  if (!week.due) return result;

  const recipients = await claimRecipients(week.until, now, options);
  result.claimed = recipients.length;
  if (recipients.length === 0) return result;

  const workspaceIds = [...new Set(recipients.map((r) => r.workspaceId))];
  const workspaces = new Map(
    (
      await db
        .select({
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
        })
        .from(organization)
        .where(inArray(organization.id, workspaceIds))
    ).map((row) => [row.id, row]),
  );
  // One report per workspace, built when its first recipient is reached
  // (one workspace at a time: a pass never floods the pool).
  const reports = new Map<
    string,
    Promise<{ report: WorkspaceReport; previous: WorkspaceReport }>
  >();
  const reportOf = (workspaceId: string) => {
    let entry = reports.get(workspaceId);
    if (!entry) {
      entry = Promise.all([
        getWorkspaceReport(workspaceId, week.from, week.until),
        getWorkspaceReport(workspaceId, week.previousFrom, week.from),
      ]).then(([report, previous]) => ({ report, previous }));
      reports.set(workspaceId, entry);
    }
    return entry;
  };

  for (const recipient of recipients) {
    const workspace = workspaces.get(recipient.workspaceId);
    if (!workspace) continue;
    const dashboard = `/dashboard/${encodeURIComponent(workspace.slug)}`;
    try {
      const { report, previous } = await reportOf(workspace.id);
      await (deps.send ?? sendTemplate)({
        to: recipient.email,
        locale: recipient.locale,
        variables: weeklyReportVariables({
          report,
          previous,
          workspace: workspace.name,
          url: new URL(`${dashboard}/analytics?period=7`, base).toString(),
          settingsUrl: new URL(`${dashboard}/settings`, base).toString(),
          locale: recipient.locale,
        }),
      });
      result.sent += 1;
    } catch (error) {
      result.failed += 1;
      logger.warn(
        { errorName: error instanceof Error ? error.name : "Error" },
        "Weekly report email failed",
      );
      await recordFailure(recipient, week.until, now).catch(() => undefined);
    }
  }
  return result;
}
