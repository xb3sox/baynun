import { isInviteOnlySignup } from "@workspace/auth/server";
import { toInternalPath } from "@workspace/shared/utils";

import { authConfig } from "~/config/auth";
import { pathsConfig } from "~/config/paths";
import { getConfiguredSocialProviders } from "~/lib/auth/social-providers";
import { getMetadata } from "~/lib/metadata";
import { AuthChatVignette } from "~/modules/auth/layout/chat-vignette";
import { claimsInvitation } from "~/modules/auth/lib/invite-only";
import { RegisterFlow } from "~/modules/auth/register";
import { SignupWaitlist } from "~/modules/auth/signup-waitlist";
import { InvitationExpired } from "~/modules/organization/invitations/invitation-expired";
import {
  getInvitationStatus,
  hasEnded,
} from "~/modules/organization/invitations/lib/status";

import env from "../../../../../env.config";

interface RegisterProps {
  readonly params?: Promise<{ locale: string }>;
  readonly searchParams: Promise<{
    redirectTo?: string;
    invitationId?: string;
    email?: string;
    invited?: string;
    inviteToken?: string;
  }>;
}

/** Sign-up is by invitation, and this address names none. */
const asksForInvite = (query: Awaited<RegisterProps["searchParams"]>) =>
  isInviteOnlySignup() && !claimsInvitation(query);

export const generateMetadata = async ({
  params,
  searchParams,
}: RegisterProps) =>
  getMetadata({
    title: asksForInvite(await searchParams)
      ? "marketing:waitlist.title"
      : "auth:register.title",
  })({ params });

const Register = async ({ searchParams }: RegisterProps) => {
  const query = await searchParams;
  const { redirectTo, invitationId, email, inviteToken } = query;
  const isInviteOnly = isInviteOnlySignup();
  if (asksForInvite(query)) {
    return <SignupWaitlist redirectTo={toInternalPath(redirectTo)} />;
  }

  const status = await getInvitationStatus({
    email,
    inviteToken,
    invitationId,
  });
  // Sign-up would send nothing. While it is open to everyone it still does,
  // whatever became of the invitation.
  if (status === "account" || (isInviteOnly && hasEnded(status))) {
    const params = new URLSearchParams(
      Object.entries({ invitationId, email, redirectTo }).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    return (
      <InvitationExpired
        isSignedIn={false}
        status={status}
        loginHref={`${pathsConfig.auth.login}?${params}`}
      />
    );
  }

  return (
    <div className="flex w-full justify-center gap-12">
      <RegisterFlow
        redirectTo={toInternalPath(redirectTo)}
        invitationId={invitationId}
        email={email}
        inviteToken={inviteToken}
        isInvited={status === "open"}
        isInviteOnly={isInviteOnly}
        socialProviders={getConfiguredSocialProviders(
          authConfig.providers.oAuth,
          env,
        )}
      />
      {/* The product, once there is room beside the card. */}
      <aside
        aria-hidden
        className="hidden w-90 shrink-0 flex-col justify-center xl:flex"
      >
        <AuthChatVignette />
      </aside>
    </div>
  );
};

export default Register;
