import { redirect } from "next/navigation";

import { toInternalPath } from "@workspace/shared/utils";

import { authConfig } from "~/config/auth";
import { getSession } from "~/lib/auth/server";
import { getConfiguredSocialProviders } from "~/lib/auth/social-providers";
import { getMetadata } from "~/lib/metadata";
import { signedInRedirect } from "~/modules/auth/lib/signed-in-redirect";
import { LoginFlow } from "~/modules/auth/login";

import env from "../../../../../env.config";

export const generateMetadata = getMetadata({
  title: "auth:login.title",
});

const Login = async ({
  searchParams,
}: {
  searchParams: Promise<{
    redirectTo?: string;
    invitationId?: string;
    email?: string;
  }>;
}) => {
  const { redirectTo, invitationId, email } = await searchParams;

  // A signed-in user has nothing to do here, and the session-bound client
  // tree did not hydrate cleanly on this page (#679).
  const session = await getSession();
  const destination = signedInRedirect({
    user: session?.user,
    redirectTo,
    email,
  });
  if (destination) {
    return redirect(destination);
  }

  return (
    <LoginFlow
      redirectTo={toInternalPath(redirectTo)}
      invitationId={invitationId}
      email={email}
      socialProviders={getConfiguredSocialProviders(
        authConfig.providers.oAuth,
        env,
      )}
    />
  );
};

export default Login;
