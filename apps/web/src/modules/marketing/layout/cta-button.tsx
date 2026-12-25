"use client";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import type { Session } from "~/lib/auth/client";

/** The invite form on the home page (`modules/marketing/waitlist/section.tsx`). */
export const INVITE_HREF = `${pathsConfig.index}#waitlist`;

/**
 * The invite form for visitors, the dashboard for signed-in users. The form
 * works whether sign-up is open or invite-only (#1057). The session comes
 * from the marketing layout (read per request on the server), so marketing
 * pages do not ship or start the auth client.
 */
export const CtaButton = ({
  initialSession,
  label,
  detail,
  ...props
}: Omit<React.ComponentProps<typeof TurboLink>, "href" | "className"> & {
  initialSession: Session | null;
  /** Replaces the default button: pass the whole `buttonVariants(…)`. */
  className?: string;
  /** Text for signed-out visitors; defaults to "Request an invite". */
  label?: string;
  /** Read out after the label, to tell apart buttons with the same one. */
  detail?: string;
}) => {
  const { t } = useTranslation(["common", "marketing"]);
  const session = initialSession;

  return (
    <TurboLink
      {...props}
      href={session?.session ? pathsConfig.dashboard.user.index : INVITE_HREF}
      className={props.className ?? buttonVariants()}
    >
      {session?.session ? t("dashboard") : (label ?? t("cta.button"))}
      {detail ? <span className="sr-only">: {detail}</span> : null}
    </TurboLink>
  );
};
