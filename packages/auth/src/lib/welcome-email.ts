import { and, eq, gt, sql } from "@workspace/db";
import { invitation, verification } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { getLocaleFromRequest } from "@workspace/i18n/server";
import { logger } from "@workspace/shared/logger";

import { InvitationStatus } from "../types";
import { isVerifiedUser } from "./utils";

/** An email confirmed later than this gets no welcome. */
const PENDING_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const pendingId = (userId: string) => `welcome-email:${userId}`;

interface WelcomeUser {
  id: string;
  email: string;
  emailVerified?: boolean | null;
  // Better Auth's hook type leaves plugin and extra fields open.
  isAnonymous?: unknown;
}

/** The parts of Better Auth's endpoint context the welcome reads. */
interface WelcomeContext {
  path?: string;
  request?: Request;
  context: {
    runInBackgroundOrAwait: (task: Promise<unknown>) => unknown;
  };
}

/** An admin's change is no sign that the person confirmed the address. */
const isAdminRequest = (ctx: WelcomeContext | null) =>
  ctx?.path?.startsWith("/admin") ?? false;

const isGuest = (user: WelcomeUser) => user.isAnonymous === true;

const isConfirmed = (user: WelcomeUser) =>
  isVerifiedUser({
    emailVerified: user.emailVerified,
    isAnonymous: isGuest(user),
  });

/** The welcome is about setting up an agent: not what a teammate came for. */
const isInvitedToTeam = async (user: WelcomeUser) => {
  const [open] = await db
    .select({ id: invitation.id })
    .from(invitation)
    .where(
      and(
        eq(sql`lower(${invitation.email})`, user.email.toLowerCase()),
        eq(invitation.status, InvitationStatus.PENDING),
        gt(invitation.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return Boolean(open);
};

const send = async (user: WelcomeUser, ctx: WelcomeContext | null) => {
  const request = ctx?.request;
  const appUrl = process.env.URL?.trim() || request?.url;
  if (!appUrl || (await isInvitedToTeam(user))) return;
  const locale = getLocaleFromRequest(request);
  const email = sendEmail({
    to: user.email,
    template: EmailTemplate.WELCOME,
    locale,
    variables: { url: new URL(`/${locale}/dashboard`, appUrl).toString() },
  });
  // Like Better Auth's own emails: after the answer where it can be.
  await (ctx ? ctx.context.runInBackgroundOrAwait(email) : email);
};

/** The account and its confirmed email stand, whatever happens here. */
const safely = async (userId: string, run: () => Promise<void>) => {
  try {
    await run();
  } catch (error) {
    logger.error(`Welcome email failed for user ${userId}`, error);
  }
};

/**
 * A new account (issue #1059). An email that is confirmed from the start
 * (Google, magic link, one-time code) is welcomed at once. Any other leaves a
 * row in `verification`, which `welcomeConfirmedUser` takes. Accounts from
 * before have no such row, so they are never welcomed.
 */
export const welcomeNewUser = (user: WelcomeUser, ctx: WelcomeContext | null) =>
  safely(user.id, async () => {
    if (isGuest(user) || isAdminRequest(ctx)) return;
    if (isConfirmed(user)) return send(user, ctx);
    await db.insert(verification).values({
      id: pendingId(user.id),
      identifier: pendingId(user.id),
      value: user.id,
      expiresAt: new Date(Date.now() + PENDING_TTL_MS),
    });
  });

/**
 * After any change to an account: the first one that finds it confirmed takes
 * the row and sends. Deleting it is the claim, so of several requests at once
 * only one sends, and a failed email is logged, not sent again.
 */
export const welcomeConfirmedUser = (
  user: WelcomeUser,
  ctx: WelcomeContext | null,
) =>
  safely(user.id, async () => {
    if (!isConfirmed(user)) return;
    const [pending] = await db
      .delete(verification)
      .where(eq(verification.id, pendingId(user.id)))
      .returning({ expiresAt: verification.expiresAt });
    // An admin's confirmation takes the row too, so no later change sends.
    if (!pending || isAdminRequest(ctx)) return;
    if (pending.expiresAt > new Date()) await send(user, ctx);
  });
