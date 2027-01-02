import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

import {
  createInviteToken,
  INVITE_TOKEN_PARAM,
  isInviteOnlySignup,
} from "@workspace/auth/server";
import { and, count, desc, eq, isNotNull, isNull, lt, or } from "@workspace/db";
import { waitlistEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { listUnsubscribeHeaders, sendEmail } from "@workspace/email/server";
import { config as i18nConfig } from "@workspace/i18n";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import {
  joinWaitlistSchema,
  WAITLIST_LAUNCH_BATCH_SIZE,
} from "../../lib/waitlist-schema";

import type { FirstTouch } from "@workspace/auth";

/**
 * Pre-launch waitlist (issue #582): double opt-in, unsubscribe, beta invites
 * and the launch email. Confirm and unsubscribe links carry an HMAC of the
 * entry id under a key of their own (HKDF from BETTER_AUTH_SECRET), so no
 * token is stored. Unsubscribing deletes the entry.
 */

const KEY_SALT = "baynun-waitlist-token";
const KEY_INFO = "baynun-waitlist-v1";

/** A repeat signup resends the confirmation at most this often. */
export const WAITLIST_CONFIRM_COOLDOWN_MS = 60 * 60 * 1000;
/** Repeat invite clicks within this window send nothing. */
export const WAITLIST_INVITE_CLAIM_MS = 60 * 1000;
/** Entries the admin list shows, newest first. */
export const WAITLIST_LIST_LIMIT = 1000;

type TokenPurpose = "confirm" | "unsubscribe";

let tokenKey: Buffer | null = null;

const getTokenKey = () => {
  tokenKey ??= Buffer.from(
    hkdfSync("sha256", env.BETTER_AUTH_SECRET, KEY_SALT, KEY_INFO, 32),
  );
  return tokenKey;
};

export const waitlistToken = (purpose: TokenPurpose, id: string) =>
  createHmac("sha256", getTokenKey()).update(`${purpose}:${id}`).digest("hex");

const verifyToken = (purpose: TokenPurpose, id: string, token: string) => {
  const expected = Buffer.from(waitlistToken(purpose, id));
  const actual = Buffer.from(token.trim());
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};

const resolveLocale = (locale: string | null | undefined) =>
  locale && (i18nConfig.locales as readonly string[]).includes(locale)
    ? locale
    : i18nConfig.defaultLocale;

/** The public app URL, without a trailing slash. */
export const waitlistBaseUrl = () => {
  const base = process.env.URL?.trim().replace(/\/+$/, "");
  if (!base) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "waitlist.url_missing",
      message: "URL is not set: waitlist links cannot be built",
    });
  }
  return base;
};

const pageUrl = (
  base: string,
  locale: string,
  purpose: TokenPurpose,
  id: string,
) => {
  const query = new URLSearchParams({
    id,
    token: waitlistToken(purpose, id),
  });
  return `${base}/${resolveLocale(locale)}/waitlist/${purpose}?${query}`;
};

/**
 * The one-click unsubscribe endpoint the List-Unsubscribe header names
 * (issue #640, RFC 8058). A mail client POSTs to it; a GET opens the page.
 */
export const waitlistOneClickUrl = (
  base: string,
  entry: { id: string; locale: string },
) => {
  const query = new URLSearchParams({
    id: entry.id,
    token: waitlistToken("unsubscribe", entry.id),
    locale: resolveLocale(entry.locale),
  });
  return `${base}/api/waitlist/unsubscribe?${query}`;
};

/** The unsubscribe page path, relative to the app (issue #640). */
export const waitlistUnsubscribePath = (
  locale: string | null | undefined,
  id: string,
  token: string,
) =>
  `/${resolveLocale(locale)}/waitlist/unsubscribe?${new URLSearchParams({ id, token })}`;

/** Signup with the email prefilled; the UTM labels credit the waitlist. */
const signupUrl = (
  base: string,
  entry: { email: string; locale: string },
  campaign: string,
  inviteToken?: string,
) => {
  const query = new URLSearchParams({
    email: entry.email,
    ...(inviteToken ? { [INVITE_TOKEN_PARAM]: inviteToken } : {}),
    utm_source: "waitlist",
    utm_campaign: campaign,
  });
  return `${base}/${resolveLocale(entry.locale)}/auth/register?${query}`;
};

/** Its token lets the invited person, and no one else, set a password. */
export const waitlistInviteUrl = (
  base: string,
  entry: { email: string; locale: string },
  now = new Date(),
) => signupUrl(base, entry, "beta_invite", createInviteToken(entry.email, now));

type WaitlistEntry = typeof waitlistEntry.$inferSelect;

const sendWaitlistEmail = (
  base: string,
  entry: WaitlistEntry,
  template:
    | typeof EmailTemplate.WAITLIST_CONFIRM
    | typeof EmailTemplate.WAITLIST_INVITE
    | typeof EmailTemplate.WAITLIST_LAUNCH,
  url: string,
) =>
  sendEmail({
    to: entry.email,
    template,
    locale: resolveLocale(entry.locale),
    variables: {
      url,
      unsubscribeUrl: pageUrl(base, entry.locale, "unsubscribe", entry.id),
    },
    headers: listUnsubscribeHeaders({ url: waitlistOneClickUrl(base, entry) }),
  });

const normalizeStoreUrl = (value: string) =>
  /^https?:\/\//i.test(value) ? value : `https://${value}`;

interface JoinWaitlistOptions {
  baseUrl?: string;
  now?: Date;
}

/**
 * Adds an email to the waitlist and sends the confirmation email. A repeat
 * signup keeps the first entry and resends the confirmation only while it
 * is unconfirmed and after the cooldown. It resolves the same for a new,
 * repeat or confirmed email and when the send fails (logged), so the form
 * does not reveal who is on the list.
 */
export const joinWaitlist = async (
  input: Record<string, unknown> & {
    locale?: string;
    firstTouch?: FirstTouch | null;
  },
  { baseUrl, now = new Date() }: JoinWaitlistOptions = {},
) => {
  const data = joinWaitlistSchema.parse(input);
  const base = baseUrl ?? waitlistBaseUrl();

  await db
    .insert(waitlistEntry)
    .values({
      email: data.email,
      storeUrl: normalizeStoreUrl(data.storeUrl),
      platform: data.platform,
      heardFrom: data.heardFrom ?? null,
      partnerCode: input.firstTouch?.partnerCode ?? null,
      utmSource: input.firstTouch?.utmSource ?? null,
      utmCampaign: input.firstTouch?.utmCampaign ?? null,
      locale: resolveLocale(input.locale),
      consentedAt: now,
    })
    .onConflictDoNothing({ target: waitlistEntry.email });

  // Claims the send, so two quick submits email once.
  const cutoff = new Date(now.getTime() - WAITLIST_CONFIRM_COOLDOWN_MS);
  const [claimed] = await db
    .update(waitlistEntry)
    .set({ confirmSentAt: now })
    .where(
      and(
        eq(waitlistEntry.email, data.email),
        isNull(waitlistEntry.confirmedAt),
        or(
          isNull(waitlistEntry.confirmSentAt),
          lt(waitlistEntry.confirmSentAt, cutoff),
        ),
      ),
    )
    .returning();
  if (!claimed) return;

  try {
    await sendWaitlistEmail(
      base,
      claimed,
      EmailTemplate.WAITLIST_CONFIRM,
      pageUrl(base, claimed.locale, "confirm", claimed.id),
    );
  } catch (error) {
    // Same answer as any other signup; the next signup retries the send.
    logger.error(error, `Waitlist confirmation email failed for ${claimed.id}`);
    await db
      .update(waitlistEntry)
      .set({ confirmSentAt: null })
      .where(eq(waitlistEntry.id, claimed.id));
  }
};

/** Confirms the entry (double opt-in); false for a bad token or no entry. */
export const confirmWaitlist = async (
  id: string,
  token: string,
  now = new Date(),
) => {
  if (!verifyToken("confirm", id, token)) return false;
  const [row] = await db
    .select({ confirmedAt: waitlistEntry.confirmedAt })
    .from(waitlistEntry)
    .where(eq(waitlistEntry.id, id));
  if (!row) return false;
  if (!row.confirmedAt) {
    await db
      .update(waitlistEntry)
      .set({ confirmedAt: now })
      .where(and(eq(waitlistEntry.id, id), isNull(waitlistEntry.confirmedAt)));
  }
  return true;
};

/**
 * The shop link somebody gave on the waitlist, for their own set-up. Only for
 * the signed-in person, and only once both the account's email and the entry's
 * are confirmed: anybody can type an address into the form.
 */
export const getOwnWaitlistStoreUrl = async (person: {
  readonly email: string;
  readonly emailVerified: boolean;
}): Promise<string | null> => {
  if (!person.emailVerified) return null;
  const [entry] = await db
    .select({ storeUrl: waitlistEntry.storeUrl })
    .from(waitlistEntry)
    .where(
      and(
        eq(waitlistEntry.email, person.email.toLowerCase()),
        isNotNull(waitlistEntry.confirmedAt),
      ),
    );
  return entry?.storeUrl ?? null;
};

/** Leaves the waitlist: the entry is deleted. False for a bad token only. */
export const unsubscribeWaitlist = async (id: string, token: string) => {
  if (!verifyToken("unsubscribe", id, token)) return false;
  await db.delete(waitlistEntry).where(eq(waitlistEntry.id, id));
  return true;
};

const confirmedFilter = isNotNull(waitlistEntry.confirmedAt);
const launchPendingFilter = and(
  confirmedFilter,
  isNull(waitlistEntry.launchEmailedAt),
);

/** The admin list, newest first, with totals. */
export const listWaitlist = async () => {
  const [entries, [totals], [confirmed], [launchPending]] = await Promise.all([
    db
      .select({
        id: waitlistEntry.id,
        email: waitlistEntry.email,
        storeUrl: waitlistEntry.storeUrl,
        platform: waitlistEntry.platform,
        heardFrom: waitlistEntry.heardFrom,
        partnerCode: waitlistEntry.partnerCode,
        utmSource: waitlistEntry.utmSource,
        utmCampaign: waitlistEntry.utmCampaign,
        createdAt: waitlistEntry.createdAt,
        confirmedAt: waitlistEntry.confirmedAt,
        invitedAt: waitlistEntry.invitedAt,
        launchEmailedAt: waitlistEntry.launchEmailedAt,
      })
      .from(waitlistEntry)
      .orderBy(desc(waitlistEntry.createdAt))
      .limit(WAITLIST_LIST_LIMIT),
    db.select({ n: count() }).from(waitlistEntry),
    db.select({ n: count() }).from(waitlistEntry).where(confirmedFilter),
    db.select({ n: count() }).from(waitlistEntry).where(launchPendingFilter),
  ]);
  return {
    entries,
    total: totals?.n ?? 0,
    confirmed: confirmed?.n ?? 0,
    launchPending: launchPending?.n ?? 0,
    isInviteOnly: isInviteOnlySignup(),
  };
};

/** Emails a confirmed entry its beta signup link; repeat invites resend. */
export const inviteWaitlistEntry = async (id: string, now = new Date()) => {
  const [entry] = await db
    .select()
    .from(waitlistEntry)
    .where(eq(waitlistEntry.id, id));
  if (!entry) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "waitlist.not_found",
      message: "Waitlist entry not found",
    });
  }
  if (!entry.confirmedAt) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "waitlist.not_confirmed",
      message: "The email is not confirmed yet",
    });
  }
  const base = waitlistBaseUrl();
  // Claims the invite: a repeat click within the window sends nothing.
  const recent = new Date(now.getTime() - WAITLIST_INVITE_CLAIM_MS);
  const [claimed] = await db
    .update(waitlistEntry)
    .set({ invitedAt: now })
    .where(
      and(
        eq(waitlistEntry.id, id),
        or(
          isNull(waitlistEntry.invitedAt),
          lt(waitlistEntry.invitedAt, recent),
        ),
      ),
    )
    .returning({ id: waitlistEntry.id });
  if (!claimed) return;
  try {
    await sendWaitlistEmail(
      base,
      entry,
      EmailTemplate.WAITLIST_INVITE,
      waitlistInviteUrl(base, entry, now),
    );
  } catch (error) {
    await db
      .update(waitlistEntry)
      .set({ invitedAt: entry.invitedAt })
      .where(eq(waitlistEntry.id, id));
    throw error;
  }
};

/**
 * Sends the launch email to the next batch of confirmed entries that have
 * not had it. Each entry is claimed before its send and released if the send
 * fails, so a repeat request never emails anyone twice.
 */
export const sendWaitlistLaunch = async (now = new Date()) => {
  // The email says anyone can start, and it is not an invitation (#1141).
  if (isInviteOnlySignup()) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "waitlist.signup_invite_only",
      message: "Sign-up is by invitation only. Open it first.",
    });
  }
  const base = waitlistBaseUrl();
  const batch = await db
    .select({ id: waitlistEntry.id })
    .from(waitlistEntry)
    .where(launchPendingFilter)
    .orderBy(waitlistEntry.createdAt)
    .limit(WAITLIST_LAUNCH_BATCH_SIZE);

  let sent = 0;
  let failed = 0;
  for (const { id } of batch) {
    const [entry] = await db
      .update(waitlistEntry)
      .set({ launchEmailedAt: now })
      .where(and(eq(waitlistEntry.id, id), launchPendingFilter))
      .returning();
    if (!entry) continue;
    try {
      await sendWaitlistEmail(
        base,
        entry,
        EmailTemplate.WAITLIST_LAUNCH,
        signupUrl(base, entry, "launch"),
      );
      sent += 1;
    } catch (error) {
      failed += 1;
      logger.error(error, `Waitlist launch email failed for ${id}`);
      await db
        .update(waitlistEntry)
        .set({ launchEmailedAt: null })
        .where(eq(waitlistEntry.id, id));
    }
  }

  const [pending] = await db
    .select({ n: count() })
    .from(waitlistEntry)
    .where(launchPendingFilter);
  // Failed sends stay pending; they are not counted as work left this round.
  return { sent, failed, remaining: Math.max((pending?.n ?? 0) - failed, 0) };
};
