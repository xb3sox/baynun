/**
 * Weekly customer health digest (#586), run by the worker: the platform
 * admins (users with the `admin` role) get one email per ISO week (UTC)
 * with the riskiest stores, each with its score and the signals that cost
 * it points. One worker computes the pass at a time (advisory lock). The
 * week is claimed in `health_digest` (unique per week) before the email is
 * sent and marked `sent_at` after, so it goes out once: if the send fails
 * the claim is released, and a claim still unsent after STALE_CLAIM_MINUTES
 * (its worker died) is sent again. Delivery is at least once: a crash
 * between the send and `sent_at` can repeat the email.
 */
import { and, eq, isNull, lt, sql } from "@workspace/db";
import { healthDigest } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import { config as i18nConfig } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import { platformAdminEmails, STALE_CLAIM_MINUTES } from "../margins/alerts";
import { isoWeek } from "./calc";
import { getHealthReport } from "./queries";

import type { HealthReport } from "./queries";
import type { EmailVariables } from "@workspace/email";

type HealthDigestVariables = EmailVariables["health-digest"];

/** Stores in the digest: the riskiest that are not healthy. */
export const HEALTH_DIGEST_SIZE = 10;
/** One worker computes the pass at a time (transaction advisory lock). */
export const HEALTH_DIGEST_LOCK_KEY = "health-digest";

export interface HealthDigestEmail {
  to: string;
  locale: string;
  variables: HealthDigestVariables;
}

export interface HealthDigestDependencies {
  /** Defaults to the mail provider (`health-digest` template). */
  send?: (email: HealthDigestEmail) => Promise<void>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
  /** The app's public URL; defaults to `URL`. */
  appUrl?: string | null;
  /** Defaults to the verified, not banned platform admins' addresses. */
  recipients?: () => Promise<string[]>;
  /** Defaults to `getHealthReport`. */
  report?: typeof getHealthReport;
}

export interface HealthDigestPassResult {
  /** The week's digest was claimed (and emailed) this pass. */
  digests: number;
  sent: number;
}

const sendTemplate = (email: HealthDigestEmail) =>
  sendEmail({ ...email, template: "health-digest" });

/** Emails the platform admins this week's digest, if not sent yet. */
export async function runHealthDigestPass(
  { now = new Date() }: { now?: Date } = {},
  deps: HealthDigestDependencies = {},
): Promise<HealthDigestPassResult> {
  const result: HealthDigestPassResult = { digests: 0, sent: 0 };
  if (!(deps.isConfigured ?? isEmailConfigured)()) return result;
  const appUrl =
    deps.appUrl === undefined ? process.env.URL?.trim() || null : deps.appUrl;
  if (!appUrl) {
    logger.warn("[health] URL is not set; health digest not sent");
    return result;
  }
  // Before any claim: a failure here leaves nothing behind.
  const recipients = await (deps.recipients ?? platformAdminEmails)();
  if (recipients.length === 0) {
    logger.warn("[health] no platform admin to email the digest to");
    return result;
  }

  const week = isoWeek(now);
  const pass = await db.transaction(async (tx) => {
    const [lock] = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext(${HEALTH_DIGEST_LOCK_KEY})) as locked`,
    );
    if (!lock?.locked) return null;
    const claimed = await claimWeek(tx, week);
    if (!claimed) return null;
    const report = await (deps.report ?? getHealthReport)({
      now,
      executor: tx,
    });
    return { report, claimed };
  });
  if (!pass) return result;

  let sent: number;
  try {
    sent = await sendDigest({
      report: pass.report,
      week,
      appUrl,
      recipients,
      send: deps.send ?? sendTemplate,
    });
  } catch (error) {
    // Nobody got it: release the claim so the next pass tries again.
    await db.delete(healthDigest).where(eq(healthDigest.id, pass.claimed));
    throw error;
  }
  await db
    .update(healthDigest)
    .set({ sentAt: sql`now()` })
    .where(eq(healthDigest.id, pass.claimed));
  return { digests: 1, sent };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Claims the week: a new row, or one still unsent after
 * STALE_CLAIM_MINUTES (its worker died before sending). Returns its id.
 */
async function claimWeek(tx: Tx, week: string): Promise<string | null> {
  const [inserted] = await tx
    .insert(healthDigest)
    .values({ period: week })
    .onConflictDoNothing()
    .returning({ id: healthDigest.id });
  if (inserted) return inserted.id;

  const [stale] = await tx
    .update(healthDigest)
    // A fresh claim: if this send dies too, it is stale again later.
    .set({ createdAt: sql`now()` })
    .where(
      and(
        eq(healthDigest.period, week),
        isNull(healthDigest.sentAt),
        lt(
          healthDigest.createdAt,
          sql`now() - make_interval(mins => ${STALE_CLAIM_MINUTES})`,
        ),
      ),
    )
    .returning({ id: healthDigest.id });
  return stale?.id ?? null;
}

/**
 * One digest to every recipient; throws when none received it. A week
 * with every store healthy still sends, saying so.
 */
async function sendDigest({
  report,
  week,
  appUrl,
  recipients,
  send,
}: {
  report: HealthReport;
  week: string;
  appUrl: string;
  recipients: string[];
  send: (email: HealthDigestEmail) => Promise<void>;
}): Promise<number> {
  const needHelp = report.rows.filter((row) => row.level !== "healthy");
  const admin = `${appUrl.replace(/\/$/, "")}/admin`;
  const variables: HealthDigestVariables = {
    url: `${admin}/health`,
    week,
    needHelp: needHelp.length,
    total: report.total,
    workspaces: needHelp.slice(0, HEALTH_DIGEST_SIZE).map((row) => ({
      name: row.name,
      url: `${admin}/organizations/${row.workspaceId}`,
      score: row.score,
      reasons: row.contributions
        .filter((entry) => entry.points > 0)
        .sort((a, b) => b.points - a.points)
        .map((entry) => ({
          signal: entry.signal,
          reason: entry.reason,
          points: entry.points,
          values: entry.values,
        })),
    })),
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
      `[health] health digest for ${week} not sent; claim released`,
      { cause: failures[0]!.reason },
    );
  }
  if (failures.length > 0) {
    logger.error(
      `[health] health digest for ${week} failed for ${failures.length} of ${results.length} recipients`,
    );
  }
  return results.length - failures.length;
}
