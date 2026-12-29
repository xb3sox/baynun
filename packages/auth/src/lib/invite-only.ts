import { APIError } from "better-auth/api";

import { and, eq, gt, isNotNull, sql } from "@workspace/db";
import { invitation, waitlistEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { NodeEnv } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";

import { env } from "../env";
import {
  InvitationStatus,
  SIGNUP_CHECK_FAILED,
  SIGNUP_INVITE_REQUIRED,
} from "../types";
import { isInviteTokenValid, readInviteToken } from "./invite-token";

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

interface SignupRequest {
  path?: string;
  body?: unknown;
}

/**
 * Whether the person signing up has shown that the email is theirs. A magic
 * link, a one-time code and a social provider verify it. An email sign-up
 * sets a password before the address is confirmed, so it needs the token from
 * the invitation email. An admin vouches for the accounts they create.
 */
const isEmailProven = (
  user: { email: string; emailVerified?: boolean },
  { path, body }: SignupRequest,
) => {
  if (path === "/sign-up/email") {
    return isInviteTokenValid(user.email, readInviteToken(body));
  }
  return user.emailVerified === true || path === "/admin/create-user";
};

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
 * tells a stranger nothing. If the lookup fails, sign-up stays closed; only
 * someone who proved the email can reach that answer.
 */
export const enforceSignupInvitation = async (
  user: { email: string; emailVerified?: boolean },
  request: SignupRequest,
) => {
  if (!isInviteOnlySignup()) return;

  if (isEmailProven(user, request)) {
    const isInvited = await hasInvitation(user.email).catch(
      (error: unknown) => {
        logger.error("Sign-up invitation check failed; refusing", error);
        throw new APIError("SERVICE_UNAVAILABLE", {
          code: SIGNUP_CHECK_FAILED,
          message: "The invitation could not be checked. Try again.",
        });
      },
    );
    if (isInvited) return;
  }

  throw new APIError("FORBIDDEN", {
    code: SIGNUP_INVITE_REQUIRED,
    message: "Sign-up is by invitation only.",
  });
};
