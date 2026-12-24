import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { createEmailVerificationToken } from "better-auth/api";

import { isInviteTokenValid, readInviteToken } from "./invite-token";

import type { User } from "better-auth";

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

  const { internalAdapter, options, secret, baseURL } = ctx.context;
  const hash = await ctx.context.password.hash(password);
  // Confirmed while the password was hashed: the account has its owner.
  const current = await internalAdapter.findUserById(user.id);
  if (!current || current.emailVerified) return;

  await internalAdapter.deleteAccounts(user.id);
  await internalAdapter.linkAccount({
    userId: user.id,
    providerId: "credential",
    accountId: user.id,
    password: hash,
  });
  await internalAdapter.deleteUserSessions(user.id);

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
