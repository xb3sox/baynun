import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import { LazyWaitlistForm } from "~/modules/marketing/waitlist/lazy-waitlist-form";
import { getHeardFrom } from "~/modules/marketing/waitlist/section";

import { LoginCta } from "./form/login/form";
import { AuthHeader } from "./layout/header";
import { invitedRegisterPath } from "./lib/invite-only";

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
    <>
      <AuthHeader
        title={t("marketing:waitlist.title")}
        description={t("marketing:waitlist.description")}
      />
      {isRefused && (
        <p role="status" className="font-medium">
          {t("auth:register.inviteOnly.refused")}
        </p>
      )}
      <LazyWaitlistForm heardFrom={heardFrom} />
      <TurboLink
        href={invitedRegisterPath(redirectTo)}
        className="hover:text-primary inline-flex min-h-6 items-center justify-center text-sm font-medium underline underline-offset-4"
      >
        {t("auth:register.inviteOnly.haveInvitation")}
      </TurboLink>
      <LoginCta />
    </>
  );
};
