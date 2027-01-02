import { useTranslation } from "@workspace/i18n";

import { formatDay } from "~/modules/common/records/format";

import type { Invitation } from "@workspace/auth";

/** The role on offer and the last day to accept, in one quiet line. */
export const InvitationTerms = ({
  invitation,
}: {
  readonly invitation: Pick<Invitation, "role" | "expiresAt">;
}) => {
  const { t, i18n } = useTranslation(["organization", "common"]);

  return (
    <span className="text-muted-foreground flex flex-wrap gap-x-1.5">
      <span>
        {t("invitations.invitation.role", {
          role: t(`common:${invitation.role}`),
        })}
      </span>
      <span aria-hidden>·</span>
      {/* The day depends on the reader's time zone. */}
      <span suppressHydrationWarning>
        {t("invitations.invitation.endsOn", {
          date: formatDay(invitation.expiresAt, i18n.language),
        })}
      </span>
    </span>
  );
};
