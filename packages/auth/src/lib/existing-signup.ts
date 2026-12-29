import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { createEmailVerificationToken } from "better-auth/api";

import { eq } from "@workspace/db";
import { account, session, user as userTable } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { isInviteTokenValid, readInviteToken } from "./invite-token";

import type { User } from "better-auth";

/**
 * One password per account, also when sign-ups arrive together: the row lock
 * runs them in turn. Undefined when the email has been confirmed meanwhile.
 */
const replacePassword = (userId: string, password: string) =>
  db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(userTable)
      .where(eq(userTable.id, userId))
      .for("update");
    if (!current || current.emailVerified) return undefined;

    await tx.delete(account).where(eq(account.userId, userId));
    await tx.insert(account).values({
      id: generateId(),
      userId,
      providerId: "credential",
      accountId: userId,
      password,
    });
    await tx.delete(session).where(eq(session.userId, userId));
    return current;
  });

/**
 * A repeated email sign-up for an account whose email was never confirmed
 * (#1030). With the invite token the new password replaces the earlier one and
 * the confirmation link goes out again. Without it nothing changes; signing in
 * sends the link again.
 */
export const onExistingUserSignUp = async (
  { user }: { user: User },
  request?: Request,
) => {
  const ctx = tryGetCurrentAuthEndpointContext();
  const password: unknown = ctx?.body?.password;
  if (
    !ctx ||
    user.emailVerified ||
    typeof password !== "string" ||
    !isInviteTokenValid(user.email, readInviteToken(ctx.body))
  ) {
    return;
  }

  const { options, secret, baseURL } = ctx.context;
  const hash = await ctx.context.password.hash(password);
  const current = await replacePassword(user.id, hash);
  if (!current) return;

  const token = await createEmailVerificationToken(
    secret,
    user.email,
    undefined,
    options.emailVerification?.expiresIn,
    { userId: user.id },
  );
  const callbackURL =
    typeof ctx.body?.callbackURL === "string" ? ctx.body.callbackURL : "/";
  await options.emailVerification?.sendVerificationEmail?.(
    {
      user: current,
      url: `${baseURL}/verify-email?${new URLSearchParams({ token, callbackURL })}`,
      token,
    },
    request,
  );
};
