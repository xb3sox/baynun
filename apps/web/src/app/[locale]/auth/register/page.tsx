import { isInviteOnlySignup } from "@workspace/auth/server";
import { toInternalPath } from "@workspace/shared/utils";
import { FieldSeparator } from "@workspace/ui-web/field";

import { authConfig } from "~/config/auth";
import { getConfiguredSocialProviders } from "~/lib/auth/social-providers";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { AnonymousLogin } from "~/modules/auth/form/anonymous";
import { LoginCta } from "~/modules/auth/form/login/form";
import { RegisterForm } from "~/modules/auth/form/register-form";
import { SocialProviders } from "~/modules/auth/form/social-providers";
import { AuthHeader } from "~/modules/auth/layout/header";
import { InvitationDisclaimer } from "~/modules/auth/layout/invitation-disclaimer";
import { claimsInvitation } from "~/modules/auth/lib/invite-only";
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

  const { t } = await getTranslation({ ns: "auth" });
  const socialProviders = getConfiguredSocialProviders(
    authConfig.providers.oAuth,
    env,
  );

  return (
    <>
      <AuthHeader
        title={t("register.header.title")}
        description={t("register.header.description")}
      />
      {invitationId && <InvitationDisclaimer />}
      <SocialProviders
        providers={socialProviders}
        redirectTo={toInternalPath(redirectTo)}
        context="signup"
      />
      {socialProviders.length > 0 && (
        <FieldSeparator>{t("divider")}</FieldSeparator>
      )}
      <div className="flex flex-col gap-2">
        <RegisterForm
          redirectTo={toInternalPath(redirectTo)}
          email={email}
          inviteToken={inviteToken}
          isInviteOnly={isInviteOnly}
        />
        {authConfig.providers.anonymous && !isInviteOnly && (
          <AnonymousLogin redirectTo={toInternalPath(redirectTo)} />
        )}
      </div>
      <LoginCta />
    </>
  );
};

export default Register;
