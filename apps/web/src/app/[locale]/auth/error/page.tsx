import { SIGNUP_CHECK_FAILED, SIGNUP_INVITE_REQUIRED } from "@workspace/auth";
import { toInternalPath } from "@workspace/shared/utils";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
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

  const { t } = await getTranslation({ ns: ["common", "auth"] });

  return (
    <div className="flex flex-col items-center justify-center gap-4">
      <Icons.CircleX
        className="text-destructive bg-destructive/10 size-12 rounded-lg p-2.5"
        strokeWidth={1.2}
      />
      <h1 className="font-heading text-center text-3xl font-semibold">
        {t("error.general")}
      </h1>

      <p className="text-muted-foreground max-w-sm text-center" role="alert">
        {error === SIGNUP_CHECK_FAILED
          ? t("auth:error.signupCheckFailed")
          : t("auth:login.recovery")}
      </p>

      <TurboLink
        href={pathsConfig.auth.login}
        className="text-muted-foreground hover:text-primary mt-3 inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
      >
        {t("goToLogin")}
      </TurboLink>
    </div>
  );
};

export default AuthError;
