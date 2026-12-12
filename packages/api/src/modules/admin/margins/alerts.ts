/**
 * AI margin alerts (#588), run by the worker: the platform admins (users
 * with the `admin` role) get one email when a workspace's gross margin this
 * UTC month drops below the alert percent (or it costs money and pays
 * nothing), and one when the platform's total AI spend reaches the monthly
 * cap. One worker computes the pass at a time (advisory lock). Each alert
 * is claimed in `ai_margin_alert` (unique per month, kind and workspace)
 * before it is sent and marked `sent_at` after, so it goes out once: if the
 * send fails the claims are released, and a claim still unsent after
 * STALE_CLAIM_MINUTES (its worker died) is sent again. Delivery is at least
 * once: a crash between the send and `sent_at` can repeat an email.
 */
import { and, eq, inArray, isNull, lt, or, sql } from "@workspace/db";
import { aiMarginAlert, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import { config as i18nConfig } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import { marginConfigFromEnv, marginPeriod } from "./calc";
import { getMarginReport } from "./queries";

import type { MarginConfig, MarginReport } from "./calc";
import type { Executor } from "./queries";
import type { EmailVariables } from "@workspace/email";

export const AI_MARGIN_ALERT_KINDS = {
  WORKSPACE_MARGIN: "workspace_margin",
  TOTAL_SPEND: "total_spend",
} as const;

type MarginAlertVariables = EmailVariables["ai-margin-alert"];

export interface MarginAlertEmail {
  to: string;
  locale: string;
  variables: MarginAlertVariables;
}

export interface MarginAlertDependencies {
  /** Defaults to the mail provider (`ai-margin-alert` template). */
  send?: (email: MarginAlertEmail) => Promise<void>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
  /** The app's public URL; defaults to `URL`. */
  appUrl?: string | null;
  /** Defaults to the verified, not banned platform admins' addresses. */
  recipients?: () => Promise<string[]>;
  /** Defaults to the environment (`marginConfigFromEnv`). */
  config?: MarginConfig;
  /** Defaults to `getMarginReport`. */
  report?: typeof getMarginReport;
}

export interface MarginAlertPassResult {
  /** Alerts newly claimed (and emailed) this pass. */
  alerts: number;
  sent: number;
}

const sendTemplate = (email: MarginAlertEmail) =>
  sendEmail({ ...email, template: "ai-margin-alert" });

/** One worker computes the pass at a time (transaction advisory lock). */
export const AI_MARGIN_ALERT_LOCK_KEY = "ai-margin-alerts";
/** An unsent claim this old belongs to a worker that died: send it again. */
export const STALE_CLAIM_MINUTES = 15;

/** Emails the platform admins about alerts not yet sent this month. */
export async function runAiMarginAlertPass(
  { now = new Date() }: { now?: Date } = {},
  deps: MarginAlertDependencies = {},
): Promise<MarginAlertPassResult> {
  const result: MarginAlertPassResult = { alerts: 0, sent: 0 };
  if (!(deps.isConfigured ?? isEmailConfigured)()) return result;
  const appUrl =
    deps.appUrl === undefined ? process.env.URL?.trim() || null : deps.appUrl;
  if (!appUrl) {
    logger.warn("[margins] URL is not set; AI margin alerts not sent");
    return result;
  }
  // Before any claim: a failure here leaves nothing behind.
  const recipients = await (deps.recipients ?? platformAdminEmails)();
  if (recipients.length === 0) {
    logger.warn("[margins] no platform admin to alert");
    return result;
  }

  const config = deps.config ?? marginConfigFromEnv();
  const period = marginPeriod(now);
  const pass = await db.transaction(async (tx) => {
    const [lock] = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext(${AI_MARGIN_ALERT_LOCK_KEY})) as locked`,
    );
    if (!lock?.locked) return null;
    const report = await (deps.report ?? getMarginReport)(period, config, {
      now,
      executor: tx,
    });
    return { report, claimed: await claimAlerts(tx, period, report) };
  });
  if (!pass || pass.claimed.length === 0) return result;
  const { report, claimed } = pass;
  const ids = claimed.map((row) => row.id);

  let sent: number;
  try {
    sent = await sendAlerts({
      report,
      claimed,
      config,
      period,
      appUrl,
      recipients,
      send: deps.send ?? sendTemplate,
    });
  } catch (error) {
    // Nobody got it: release the claims so the next pass tries again.
    await db.delete(aiMarginAlert).where(inArray(aiMarginAlert.id, ids));
    throw error;
  }
  await db
    .update(aiMarginAlert)
    .set({ sentAt: sql`now()` })
    .where(inArray(aiMarginAlert.id, ids));
  return { alerts: claimed.length, sent };
}

interface ClaimedAlert {
  id: string;
  kind: string;
  workspaceId: string | null;
}

/**
 * Claims this month's new alerts, plus any claim of a current candidate
 * still unsent after STALE_CLAIM_MINUTES (its worker died before sending).
 */
async function claimAlerts(
  tx: Executor,
  period: string,
  report: MarginReport,
): Promise<ClaimedAlert[]> {
  const candidates = [
    ...report.rows
      .filter((row) => row.belowThreshold)
      .map((row) => ({
        period,
        kind: AI_MARGIN_ALERT_KINDS.WORKSPACE_MARGIN,
        workspaceId: row.workspaceId,
      })),
    ...(report.overSpendCap
      ? [{ period, kind: AI_MARGIN_ALERT_KINDS.TOTAL_SPEND, workspaceId: null }]
      : []),
  ];
  if (candidates.length === 0) return [];
  const columns = {
    id: aiMarginAlert.id,
    kind: aiMarginAlert.kind,
    workspaceId: aiMarginAlert.workspaceId,
  };

  const inserted = await tx
    .insert(aiMarginAlert)
    .values(candidates)
    .onConflictDoNothing()
    .returning(columns);

  const keys = new Set(candidates.map(alertKey));
  const stale = (
    await tx
      .select(columns)
      .from(aiMarginAlert)
      .where(
        and(
          eq(aiMarginAlert.period, period),
          isNull(aiMarginAlert.sentAt),
          lt(
            aiMarginAlert.createdAt,
            sql`now() - make_interval(mins => ${STALE_CLAIM_MINUTES})`,
          ),
        ),
      )
      .for("update", { skipLocked: true })
  ).filter((row) => keys.has(alertKey(row)));
  if (stale.length > 0) {
    // A fresh claim: if this send dies too, it is stale again later.
    await tx
      .update(aiMarginAlert)
      .set({ createdAt: sql`now()` })
      .where(
        inArray(
          aiMarginAlert.id,
          stale.map((row) => row.id),
        ),
      );
  }
  return [...inserted, ...stale];
}

const alertKey = (row: { kind: string; workspaceId: string | null }) =>
  `${row.kind}:${row.workspaceId ?? ""}`;

/** One digest to every recipient; throws when none received it. */
async function sendAlerts({
  report,
  claimed,
  config,
  period,
  appUrl,
  recipients,
  send,
}: {
  report: MarginReport;
  claimed: ClaimedAlert[];
  config: MarginConfig;
  period: string;
  appUrl: string;
  recipients: string[];
  send: (email: MarginAlertEmail) => Promise<void>;
}): Promise<number> {
  const below = report.rows.filter((row) => row.belowThreshold);
  const newWorkspaces = new Set(
    claimed.flatMap((row) => (row.workspaceId ? [row.workspaceId] : [])),
  );
  const totalCrossed = claimed.some(
    (row) => row.kind === AI_MARGIN_ALERT_KINDS.TOTAL_SPEND,
  );
  const variables: MarginAlertVariables = {
    url: `${appUrl.replace(/\/$/, "")}/admin/margins?month=${period}`,
    period,
    threshold: `${config.alertMarginPercent}%`,
    workspaces: below
      .filter((row) => newWorkspaces.has(row.workspaceId))
      .map((row) => ({
        name: row.name,
        margin: row.marginPercent === null ? "" : `${row.marginPercent}%`,
        revenue: formatUsd(row.revenueUsd),
        cost: formatUsd(row.aiCostUsd + row.whatsappFeesUsd),
      })),
    totalSpend: totalCrossed ? formatUsd(report.totals.aiCostUsd) : "",
    spendCap:
      totalCrossed && config.monthlySpendCapUsd !== null
        ? formatUsd(config.monthlySpendCapUsd)
        : "",
  };

  const locale = i18nConfig.defaultLocale;
  const results = await Promise.allSettled(
    recipients.map((to) => send({ to, locale, variables })),
  );
  const failures = results.filter(
    (entry): entry is PromiseRejectedResult => entry.status === "rejected",
  );
  if (failures.length === results.length) {
    throw new Error(
      `[margins] AI margin alert for ${period} not sent; claims released`,
      { cause: failures[0]!.reason },
    );
  }
  if (failures.length > 0) {
    logger.error(
      `[margins] AI margin alert for ${period} failed for ${failures.length} of ${results.length} recipients`,
    );
  }
  return results.length - failures.length;
}

/** Verified, not banned users with the platform `admin` role. */
export async function platformAdminEmails(): Promise<string[]> {
  const rows = await db
    .select({ email: user.email })
    .from(user)
    .where(
      and(
        sql`'admin' = any(string_to_array(${user.role}, ','))`,
        eq(user.emailVerified, true),
        or(isNull(user.banned), eq(user.banned, false)),
      ),
    );
  return rows.map((row) => row.email);
}

const formatUsd = (value: number) =>
  `$${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
