import { buttonVariants } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";

import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import { LazyWaitlistForm } from "~/modules/marketing/waitlist/lazy-waitlist-form";
import { getHeardFrom } from "~/modules/marketing/waitlist/section";

import { AuthCard } from "./layout/auth-card";
import { LoginCta } from "./layout/auth-links";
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
    <AuthCard footer={<LoginCta />}>
      <FocusCardHeader
        title={t("marketing:waitlist.title")}
        description={t("marketing:waitlist.description")}
      />
      {isRefused && (
        <p role="status" className="text-sm font-medium">
          {t("auth:register.inviteOnly.refused")}
        </p>
      )}
      <LazyWaitlistForm heardFrom={heardFrom} />
      <TurboLink
        href={invitedRegisterPath(redirectTo)}
        className={buttonVariants({ variant: "outline" })}
      >
        {t("auth:register.inviteOnly.haveInvitation")}
      </TurboLink>
    </AuthCard>
  );
};
