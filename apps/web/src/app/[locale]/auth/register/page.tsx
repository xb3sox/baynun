import { isInviteOnlySignup } from "@workspace/auth/server";
import { toInternalPath } from "@workspace/shared/utils";

import { authConfig } from "~/config/auth";
import { getConfiguredSocialProviders } from "~/lib/auth/social-providers";
import { getMetadata } from "~/lib/metadata";
import { AuthChatVignette } from "~/modules/auth/layout/chat-vignette";
import { claimsInvitation } from "~/modules/auth/lib/invite-only";
import { RegisterFlow } from "~/modules/auth/register";
import { SignupWaitlist } from "~/modules/auth/signup-waitlist";

import env from "../../../../../env.config";

export const generateMetadata = getMetadata({
  title: "auth:register.title",
});

const Register = async ({
  searchParams,
}: {
  searchParams: Promise<{
    redirectTo?: string;
    invitationId?: string;
    email?: string;
    invited?: string;
    inviteToken?: string;
  }>;
}) => {
  const { redirectTo, invitationId, email, invited, inviteToken } =
    await searchParams;
  const isInviteOnly = isInviteOnlySignup();
  if (isInviteOnly && !claimsInvitation({ email, invitationId, invited })) {
    return <SignupWaitlist redirectTo={toInternalPath(redirectTo)} />;
  }

  return (
    <div className="relative w-full max-w-100">
      <RegisterFlow
        redirectTo={toInternalPath(redirectTo)}
        invitationId={invitationId}
        email={email}
        inviteToken={inviteToken}
        isInviteOnly={isInviteOnly}
        socialProviders={getConfiguredSocialProviders(
          authConfig.providers.oAuth,
          env,
        )}
      />
      {/* The product, once there is room beside the card. The card stays
          where it is on the sign-in page. */}
      <aside
        aria-hidden
        className="absolute inset-y-0 start-full ms-12 hidden w-90 flex-col justify-center xl:flex"
      >
        <AuthChatVignette />
      </aside>
    </div>
  );
};

export default Register;
