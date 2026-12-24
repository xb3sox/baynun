import { SIGNUP_INVITE_REQUIRED } from "@workspace/auth";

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
}: RegisterParams) => Boolean(email ?? invitationId ?? invited);

export const invitedRegisterPath = (redirectTo?: string) =>
  `${pathsConfig.auth.register}?${new URLSearchParams({
    invited: "1",
    ...(redirectTo ? { redirectTo } : {}),
  })}`;

/** Where a refused sign-up lands, from a provider or from a form. */
export const SIGNUP_REFUSED_PATH = `${pathsConfig.auth.error}?${new URLSearchParams(
  { error: SIGNUP_INVITE_REQUIRED },
)}`;
