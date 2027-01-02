import { timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { InvitationStatus } from "@workspace/auth";
import { createInviteToken } from "@workspace/auth/server";
import { and, eq, gt, isNotNull, sql } from "@workspace/db";
import { invitation, user, waitlistEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

/** What an invitation link carries. Anyone can write one. */
export const invitationLinkSchema = z.object({
  email: z.string().max(254),
  inviteToken: z.string().max(200),
  /** A workspace invitation; a beta invitation has none. */
  invitationId: z.string().max(64).optional(),
});

type InvitationLink = z.infer<typeof invitationLinkSchema>;

/**
 * - `unknown`: the link is not signed for this email. Nothing was looked up.
 * - `open`: it works, and the email has no confirmed account yet.
 * - `account`: it works, and the email has an account to sign in with.
 * - `expired`, `canceled`, `used`: it no longer works, and why.
 * - `closed`: it no longer works for any other reason.
 */
type LinkStatus =
  | "unknown"
  | "open"
  | "account"
  | "expired"
  | "canceled"
  | "used"
  | "closed";

const expiryOf = (token: string) => Number(token.split(".")[0]);

/**
 * When the token runs out, or `null` if it was not signed for this email. The
 * token is made again for the expiry it states and compared as a whole.
 */
const readTokenExpiry = (email: string, token: string) => {
  const expiresAt = expiryOf(token);
  if (!Number.isSafeInteger(expiresAt)) return null;
  const lifetime = expiryOf(createInviteToken(email, new Date(0)));
  const expected = Buffer.from(
    createInviteToken(email, new Date((expiresAt - lifetime) * 1000)),
  );
  const actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual)
    ? new Date(expiresAt * 1000)
    : null;
};

const hasConfirmedAccount = async (address: string) => {
  const [row] = await db
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.email, address), eq(user.emailVerified, true)))
    .limit(1);
  return Boolean(row);
};

/** The token signs the email and not the id, so both must match. */
const readWorkspaceInvitation = async (
  address: string,
  id: string,
  now: Date,
): Promise<LinkStatus> => {
  const [row] = await db
    .select({ status: invitation.status, expiresAt: invitation.expiresAt })
    .from(invitation)
    .where(
      and(eq(invitation.id, id), eq(sql`lower(${invitation.email})`, address)),
    )
    .limit(1);
  switch (row?.status) {
    case InvitationStatus.PENDING:
      return row.expiresAt > now ? "open" : "expired";
    case InvitationStatus.ACCEPTED:
      return "used";
    case InvitationStatus.CANCELED:
      return "canceled";
    default:
      return "closed";
  }
};

/** As sign-up decides it: an invited entry or any open team invitation. */
const readBetaInvitation = async (
  address: string,
  now: Date,
): Promise<LinkStatus> => {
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
          gt(invitation.expiresAt, now),
        ),
      )
      .limit(1),
  ]);
  return (entry ?? pending) ? "open" : "closed";
};

/**
 * Where an invitation stands, told only to the person who got its email: the
 * signed token is checked first, and without it every link gets the same
 * answer and no lookup, so neither the answer nor its timing says who is
 * invited or has an account.
 */
export const getInvitationStatus = async (
  { email, inviteToken, invitationId }: InvitationLink,
  now = new Date(),
): Promise<LinkStatus> => {
  const address = email.trim().toLowerCase();
  const expiresAt = readTokenExpiry(address, inviteToken);
  if (!expiresAt) return "unknown";
  // An old link proves less: it only learns its own age.
  if (expiresAt <= now) return "expired";

  const [status, hasAccount] = await Promise.all([
    invitationId
      ? readWorkspaceInvitation(address, invitationId, now)
      : readBetaInvitation(address, now),
    hasConfirmedAccount(address),
  ]);
  // A beta invitation ends with the account; a team one is still to accept.
  return hasAccount && (status === "open" || !invitationId)
    ? "account"
    : status;
};
