import { SIGNUP_CHECK_FAILED, SIGNUP_INVITE_REQUIRED } from "@workspace/auth";
import { toInternalPath } from "@workspace/shared/utils";
import { buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { SignupWaitlist } from "~/modules/auth/signup-waitlist";
import { TurboLink } from "~/modules/common/turbo-link";

const AuthError = async ({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; redirectTo?: string }>;
}) => {
  const { error, redirectTo } = await searchParams;
  if (error === SIGNUP_INVITE_REQUIRED) {
    return <SignupWaitlist redirectTo={toInternalPath(redirectTo)} isRefused />;
  }

  const { t } = await getTranslation({ ns: "auth" });
  const isSignupCheck = error === SIGNUP_CHECK_FAILED;
  const backTo = toInternalPath(redirectTo);

  return (
    <AuthCard>
      <FocusCardHeader
        icon={<Icons.TriangleAlert />}
        title={
          isSignupCheck
            ? t("error.signupCheckFailedTitle")
            : t("login.recoveryTitle")
        }
        description={
          isSignupCheck ? t("error.signupCheckFailed") : t("login.recovery")
        }
      />
      <TurboLink
        href={
          backTo
            ? `${pathsConfig.auth.login}?${new URLSearchParams({ redirectTo: backTo })}`
            : pathsConfig.auth.login
        }
        className={buttonVariants()}
      >
        {t("goToLogin")}
      </TurboLink>
    </AuthCard>
  );
};

export default AuthError;
