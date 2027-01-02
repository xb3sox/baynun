import { pathsConfig } from "~/config/paths";

interface InvitationLink {
  readonly invitationId: string;
  readonly email?: string;
  readonly inviteToken?: string;
}

/** The query that takes an invited person through sign-in and back here. */
export const invitationSignInParams = ({
  invitationId,
  email,
  inviteToken,
}: InvitationLink) => {
  const params = new URLSearchParams({ invitationId });
  if (email) params.set("email", email);
  params.set("redirectTo", `${pathsConfig.auth.join}?${params.toString()}`);
  // Not in the way back: only creating the account needs it.
  if (inviteToken) params.set("inviteToken", inviteToken);
  return params;
};
