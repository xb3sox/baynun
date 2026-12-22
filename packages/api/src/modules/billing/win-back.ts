/**
 * Win-back email (issue #585): 14 days after a store canceled in the cancel
 * flow, its billing owners get one email in the canceller's language (AR or
 * EN) inviting them back. Each canceled period is claimed once (a
 * conditional write), so it is sent at most once even with several workers;
 * a store that is paying again is skipped. Every email carries a one-click
 * List-Unsubscribe link, and an owner who used it gets no more win-backs.
 */
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import { and, asc, eq, gt, inArray, isNull, lte, ne } from "@workspace/db";
import {
  billingEmailOptOut,
  customer,
  member,
  subscription,
  subscriptionCancellation,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import {
  isEmailConfigured,
  listUnsubscribeHeaders,
  sendEmail,
} from "@workspace/email/server";
import { config as i18nConfig } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import { env } from "../../env";
import { effectiveCancelOutcome } from "./cancel-outcome";

import type { EmailVariables } from "@workspace/email";
import type { EmailHeaders } from "@workspace/email/server";

export const WIN_BACK_DELAY_MS = 14 * 24 * 60 * 60 * 1000;
/** Canceled periods read per pass. */
export const WIN_BACK_BATCH_SIZE = 50;
/** The opt-out topic the unsubscribe link writes. */
export const WIN_BACK_TOPIC = "win_back";

const KEY_SALT = "baynun-billing-email-token";
const KEY_INFO = "baynun-billing-email-v1";
/** Members who manage billing, as for the other billing emails. */
const BILLING_ROLES = ["owner", "admin"];

export interface WinBackEmail {
  to: string;
  locale: string;
  template: typeof EmailTemplate.WIN_BACK;
  variables: EmailVariables[typeof EmailTemplate.WIN_BACK];
  headers: EmailHeaders;
}

export interface WinBackPassOptions {
  now?: Date;
  /** The public app URL; defaults to `URL`. */
  baseUrl?: string;
  /** Defaults to the mail provider. */
  send?: (email: WinBackEmail) => Promise<unknown>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
  batchSize?: number;
  /** Restrict to these workspaces (tests on a shared database). */
  referenceIds?: string[];
}

export interface WinBackPassResult {
  sent: number;
  /** Claimed but not emailed: paying again, or every owner unsubscribed. */
  skipped: number;
  failed: number;
}

let tokenKey: Buffer | null = null;

const getTokenKey = () => {
  tokenKey ??= Buffer.from(
    hkdfSync("sha256", env.BETTER_AUTH_SECRET, KEY_SALT, KEY_INFO, 32),
  );
  return tokenKey;
};

/** The unsubscribe token for one user and topic (HMAC, nothing stored). */
export const billingEmailToken = (userId: string, topic = WIN_BACK_TOPIC) =>
  createHmac("sha256", getTokenKey())
    .update(`${topic}:${userId}`)
    .digest("hex");

const verifyToken = (userId: string, token: string) => {
  const expected = Buffer.from(billingEmailToken(userId));
  const actual = Buffer.from(token.trim());
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};

const resolveLocale = (locale: string | null | undefined) =>
  locale && (i18nConfig.locales as readonly string[]).includes(locale)
    ? locale
    : i18nConfig.defaultLocale;

const linkQuery = (userId: string, locale: string) =>
  new URLSearchParams({
    u: userId,
    t: billingEmailToken(userId),
    locale: resolveLocale(locale),
  });

/** The RFC 8058 one-click target the List-Unsubscribe header names. */
export const billingEmailOneClickUrl = (
  base: string,
  userId: string,
  locale: string,
) => `${base}/api/billing/email/unsubscribe?${linkQuery(userId, locale)}`;

/** The unsubscribe page (a button that posts), relative to the app. */
export const billingEmailUnsubscribePath = (
  locale: string | null | undefined,
  userId: string,
  token: string,
) =>
  `/${resolveLocale(locale)}/email/unsubscribe?${new URLSearchParams({ u: userId, t: token })}`;

/**
 * Opts the user out of win-back emails. False for a bad token only; a repeat
 * is a no-op.
 */
export const unsubscribeBillingEmail = async (
  userId: string,
  token: string,
) => {
  if (!userId || !verifyToken(userId, token)) return false;
  await db
    .insert(billingEmailOptOut)
    .values({ userId, topic: WIN_BACK_TOPIC })
    .onConflictDoNothing();
  return true;
};

/** Billing owners of the workspace (a personal workspace: its user). */
const recipientsOf = async (workspaceId: string) => {
  const owners = await db
    .select({ id: user.id, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        inArray(member.role, BILLING_ROLES),
      ),
    );
  if (owners.length) return owners;
  return db
    .select({ id: user.id, email: user.email })
    .from(user)
    .where(eq(user.id, workspaceId))
    .limit(1);
};

const optedOut = async (userIds: string[]) =>
  new Set(
    userIds.length
      ? (
          await db
            .select({ userId: billingEmailOptOut.userId })
            .from(billingEmailOptOut)
            .where(
              and(
                inArray(billingEmailOptOut.userId, userIds),
                eq(billingEmailOptOut.topic, WIN_BACK_TOPIC),
              ),
            )
        ).map((row) => row.userId)
      : [],
  );

/** Another live (or already paid, future) period of the workspace. */
const isPayingAgain = async (
  workspaceId: string,
  canceledId: string,
  now: Date,
) => {
  const [row] = await db
    .select({ id: subscription.id })
    .from(subscription)
    .innerJoin(customer, eq(customer.id, subscription.customerId))
    .where(
      and(
        eq(customer.referenceId, workspaceId),
        ne(subscription.id, canceledId),
        inArray(subscription.status, ["active", "trialing"]),
        gt(subscription.periodEndsAt, now),
      ),
    )
    .limit(1);
  return Boolean(row);
};

const appUrl = () => process.env.URL?.trim().replace(/\/+$/, "") || null;

/** The pricing page, where the store can pick a plan again. */
const pricingUrl = (base: string, locale: string) =>
  `${base}/${locale}/pricing?${new URLSearchParams({
    utm_source: "email",
    utm_campaign: "win_back",
  })}`;

const sendTemplate = (email: WinBackEmail) => sendEmail(email);

/** Claims the row once; null when another pass already did. */
const claim = async (id: string, now: Date) =>
  (
    await db
      .update(subscriptionCancellation)
      .set({ winBackAt: now })
      .where(
        and(
          eq(subscriptionCancellation.id, id),
          isNull(subscriptionCancellation.winBackAt),
        ),
      )
      .returning()
  )[0] ?? null;

const settle = (id: string, result: string | null) =>
  db
    .update(subscriptionCancellation)
    .set(
      result === null
        ? { winBackAt: null, winBackResult: null }
        : {
            winBackResult: result,
          },
    )
    .where(eq(subscriptionCancellation.id, id));

/**
 * One pass: emails every canceled period whose cancel is 14 days old and
 * whose access has ended, not yet claimed. Nothing is claimed while email or the app URL is not set up, so
 * those periods are emailed once it is. A period whose every send failed is
 * released for the next pass; one that reached any owner is done.
 */
export const runWinBackPass = async ({
  now = new Date(),
  baseUrl,
  send = sendTemplate,
  isConfigured = isEmailConfigured,
  batchSize = WIN_BACK_BATCH_SIZE,
  referenceIds,
}: WinBackPassOptions = {}): Promise<WinBackPassResult> => {
  const result: WinBackPassResult = { sent: 0, skipped: 0, failed: 0 };
  const base = baseUrl ?? appUrl();
  if (!isConfigured() || !base) {
    logger.warn("[billing] email or URL not set; win-back emails wait");
    return result;
  }

  const due = await db
    .select({ id: subscriptionCancellation.id })
    .from(subscriptionCancellation)
    .innerJoin(
      subscription,
      eq(subscription.id, subscriptionCancellation.subscriptionId),
    )
    .where(
      and(
        // Downgrades get none; a portal cancel only once the provider
        // reports the period canceled.
        eq(effectiveCancelOutcome, "canceled"),
        isNull(subscriptionCancellation.winBackAt),
        lte(
          subscriptionCancellation.createdAt,
          new Date(now.getTime() - WIN_BACK_DELAY_MS),
        ),
        // Not while the canceled period still runs: 14 days after the
        // cancel, or when access ends if that is later.
        lte(subscription.periodEndsAt, now),
        referenceIds
          ? inArray(subscriptionCancellation.workspaceId, referenceIds)
          : undefined,
      ),
    )
    .orderBy(asc(subscriptionCancellation.createdAt))
    .limit(batchSize);

  for (const { id } of due) {
    const row = await claim(id, now);
    if (!row) continue;

    if (await isPayingAgain(row.workspaceId, row.subscriptionId, now)) {
      await settle(row.id, "resubscribed");
      result.skipped += 1;
      continue;
    }
    const owners = await recipientsOf(row.workspaceId);
    const out = await optedOut(owners.map((owner) => owner.id));
    const recipients = owners.filter((owner) => !out.has(owner.id));
    if (!recipients.length) {
      await settle(row.id, "unsubscribed");
      result.skipped += 1;
      continue;
    }

    const locale = resolveLocale(row.locale);
    let delivered = 0;
    for (const recipient of recipients) {
      const query = linkQuery(recipient.id, locale);
      try {
        await send({
          to: recipient.email,
          locale,
          template: EmailTemplate.WIN_BACK,
          variables: {
            url: pricingUrl(base, locale),
            unsubscribeUrl: `${base}${billingEmailUnsubscribePath(
              locale,
              recipient.id,
              query.get("t") ?? "",
            )}`,
          },
          headers: listUnsubscribeHeaders({
            url: billingEmailOneClickUrl(base, recipient.id, locale),
          }),
        });
        delivered += 1;
      } catch (error) {
        logger.error(
          `[billing] win-back email for ${row.id} failed: ${String(error)}`,
        );
      }
    }
    if (delivered) {
      await settle(row.id, "sent");
      result.sent += 1;
    } else {
      // Nobody got it: the next pass tries again.
      await settle(row.id, null);
      result.failed += 1;
    }
  }
  return result;
};
