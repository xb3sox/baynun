import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Icons } from "@workspace/ui-web/icons";

import { getTranslation } from "~/lib/i18n";
import { LazyWaitlistForm } from "~/modules/marketing/waitlist/lazy-waitlist-form";
import { getHeardFrom } from "~/modules/marketing/waitlist/section";

import { AuthCard } from "./layout/auth-card";
import { LoginCta, QuietLink } from "./layout/auth-links";
import { invitedRegisterPath } from "./lib/invite-only";
import { RefusedTitle } from "./refused-title";

interface SignupWaitlistProps {
  readonly redirectTo?: string;
  /** Came back from a sign-up that was refused: say why. */
  readonly isRefused?: boolean;
}

/** The waitlist in place of sign-up while it is invite-only (issue #1030). */
export const SignupWaitlist = async ({
  redirectTo,
  isRefused = false,
}: SignupWaitlistProps) => {
  const [{ t }, heardFrom] = await Promise.all([
    getTranslation({ ns: ["auth", "marketing"] }),
    getHeardFrom(),
  ]);

  return (
    <AuthCard footer={<LoginCta />}>
      <LazyWaitlistForm
        heardFrom={heardFrom}
        intro={
          <>
            {isRefused && (
              <Alert role="status">
                <Icons.Info aria-hidden />
                <AlertTitle className="line-clamp-none">
                  <RefusedTitle />
                </AlertTitle>
                <AlertDescription>
                  <p>{t("auth:register.inviteOnly.refused")}</p>
                  <QuietLink
                    href={invitedRegisterPath(redirectTo)}
                    // The tap area on phones reaches over the notice's own space.
                    className="self-start max-md:-my-2.5"
                  >
                    {t("auth:inbox.changeEmail")}
                  </QuietLink>
                </AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col gap-3">
              <FocusCardHeader
                title={t("marketing:waitlist.title")}
                description={t("marketing:waitlist.description")}
              />
              {!isRefused && (
                <QuietLink
                  href={invitedRegisterPath(redirectTo)}
                  className="self-start"
                >
                  {t("auth:register.inviteOnly.haveInvitation")}
                </QuietLink>
              )}
            </div>
          </>
        }
      />
    </AuthCard>
  );
};
