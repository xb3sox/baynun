import { SIGNUP_INVITE_REQUIRED } from "@workspace/auth";
import { toInternalPath } from "@workspace/shared/utils";

import { pathsConfig } from "~/config/paths";

interface RegisterParams {
  readonly email?: string;
  readonly invitationId?: string;
  readonly invited?: string;
}

/**
 * While sign-up is invite-only, the register page shows the form only to
 * visitors who say they are invited: an invite link (it carries an email or an
 * invitation id) or the "I have an invitation" link. Never looked up here:
 * the answer would tell a stranger who is invited. The server decides when the
 * account is created.
 */
export const claimsInvitation = ({
  email,
  invitationId,
  invited,
}: RegisterParams) => Boolean(email || invitationId || invited);

export const invitedRegisterPath = (redirectTo?: string) =>
  `${pathsConfig.auth.register}?${new URLSearchParams({
    invited: "1",
    ...(redirectTo ? { redirectTo } : {}),
  })}`;

/** Where a provider or a magic link returns on an error; keeps the way back. */
export const authErrorPath = (redirectTo?: string) =>
  redirectTo
    ? `${pathsConfig.auth.error}?${new URLSearchParams({ redirectTo })}`
    : pathsConfig.auth.error;

/** Where a sign-up refused in a form lands, from the page's own query. */
export const signupRefusedPath = (search: string) => {
  const redirectTo = toInternalPath(
    new URLSearchParams(search).get("redirectTo") ?? undefined,
  );
  return `${pathsConfig.auth.error}?${new URLSearchParams({
    error: SIGNUP_INVITE_REQUIRED,
    ...(redirectTo ? { redirectTo } : {}),
  })}`;
};
