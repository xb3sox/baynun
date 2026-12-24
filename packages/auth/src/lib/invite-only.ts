import { APIError } from "better-auth/api";

import { and, eq, gt, isNotNull, sql } from "@workspace/db";
import { invitation, waitlistEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { NodeEnv } from "@workspace/shared/constants";

import { env } from "../env";
import { InvitationStatus, SIGNUP_INVITE_REQUIRED } from "../types";

/**
 * AUTH_INVITE_ONLY, server-side only. Unset means closed in production (a
 * forgotten setting must not open the beta) and open in development and tests.
 */
export const resolveInviteOnly = (
  value: string | undefined,
  nodeEnv: string | undefined,
) => (value ? value !== "false" : nodeEnv === NodeEnv.PRODUCTION);

/** Whether a new account needs an invitation (issue #1030). */
export const isInviteOnlySignup = () =>
  resolveInviteOnly(env.AUTH_INVITE_ONLY, env.NODE_ENV);

/**
 * Sign-ups that may start with an unproven email: an email sign-up cannot sign
 * in before it confirms the address, and an admin vouches for theirs. Anywhere
 * else (a social provider above all) an unverified email proves nothing, so it
 * cannot use someone's invitation.
 */
const UNVERIFIED_EMAIL_PATHS = new Set([
  "/sign-up/email",
  "/admin/create-user",
]);

/** An invited waitlist entry, or a pending workspace invitation in date. */
const hasInvitation = async (email: string) => {
  const address = email.trim().toLowerCase();
  const [[entry], [pending]] = await Promise.all([
    db
      .select({ id: waitlistEntry.id })
      .from(waitlistEntry)
      .where(
        and(
          eq(waitlistEntry.email, address),
          isNotNull(waitlistEntry.invitedAt),
        ),
      )
      .limit(1),
    db
      .select({ id: invitation.id })
      .from(invitation)
      .where(
        and(
          eq(sql`lower(${invitation.email})`, address),
          eq(invitation.status, InvitationStatus.PENDING),
          gt(invitation.expiresAt, new Date()),
        ),
      )
      .limit(1),
  ]);
  return Boolean(entry ?? pending);
};

/**
 * Refuses a new account without an invitation. Called from the user-create
 * hook, which every Better Auth sign-up passes and no sign-in of an existing
 * user does. The status must stay 403: Better Auth then answers an email
 * sign-up as it does for an address that already has an account, so the form
 * tells a stranger nothing.
 */
export const enforceSignupInvitation = async (
  user: { email: string; emailVerified?: boolean },
  path: string | undefined,
) => {
  if (!isInviteOnlySignup()) return;

  const isEmailTrusted =
    user.emailVerified === true ||
    (path !== undefined && UNVERIFIED_EMAIL_PATHS.has(path));
  if (isEmailTrusted && (await hasInvitation(user.email))) return;

  throw new APIError("FORBIDDEN", {
    code: SIGNUP_INVITE_REQUIRED,
    message: "Sign-up is by invitation only.",
  });
};
