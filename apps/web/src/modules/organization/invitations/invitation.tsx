"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Trans, useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { FocusCardHeader } from "@workspace/ui-web/focus-card";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { FormError } from "~/modules/auth/form/parts";
import { AuthCard } from "~/modules/auth/layout/auth-card";
import { QuietLink } from "~/modules/auth/layout/auth-links";
import { shownInForm, useFormProblem } from "~/modules/auth/lib/form-problem";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";
import { organization } from "~/modules/organization/lib/api";
import { user } from "~/modules/user/lib/api";

import { InvitationTerms } from "./invitation-terms";
import { InvitedEmail } from "./invited-email";

import type { Invitation as InvitationType } from "@workspace/auth";

interface InvitationProps {
  readonly invitation: InvitationType & {
    inviterEmail: string;
  };
  readonly organization: {
    slug: string | null;
    name: string;
    logo: string | null;
  };
}

export const Invitation = (props: InvitationProps) => {
  const { t, i18n } = useTranslation("organization");
  const router = useLocaleRouter();
  const session = authClient.useSession();
  const userId = session.data?.user.id;
  const listOrganizations = authClient.useListOrganizations();

  const queryClient = useQueryClient();
  const acceptInvitation = useMutation({
    ...organization.mutations.invitations.accept,
    ...shownInForm,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        user.queries.invitations.getAll(userId),
      );
      await listOrganizations.refetch();
      router.replace(
        pathsConfig.dashboard.organization(props.organization.slug ?? "").index,
      );
    },
  });
  const rejectInvitation = useMutation({
    ...organization.mutations.invitations.reject,
    ...shownInForm,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        user.queries.invitations.getAll(userId),
      );
      router.replace(pathsConfig.dashboard.user.index);
    },
  });

  const problem = useFormProblem(
    acceptInvitation.error ?? rejectInvitation.error,
  );
  const isBusy = acceptInvitation.isPending || rejectInvitation.isPending;
  // Stays busy until the workspace opens.
  const isLeaving = acceptInvitation.isSuccess || rejectInvitation.isSuccess;

  return (
    <AuthCard>
      <div className="flex flex-col gap-4">
        <WorkspaceLogo
          name={props.organization.name}
          logo={props.organization.logo}
          size={56}
        />
        <FocusCardHeader
          title={
            <span className="wrap-anywhere">
              {t("invitations.invitation.title", {
                organizationName: isolate(props.organization.name),
              })}
            </span>
          }
          description={
            <Trans
              i18n={i18n}
              i18nKey="invitations.invitation.description"
              ns="organization"
              values={{ inviterEmail: props.invitation.inviterEmail }}
              components={{ bold: <InvitedEmail /> }}
            />
          }
        />
      </div>

      <div className="flex flex-col gap-1 text-sm">
        <InvitationTerms invitation={props.invitation} />
        <p>{t(`roleSummary.${props.invitation.role}`)}</p>
      </div>

      <div className="flex flex-col gap-3">
        <FormError message={problem?.message} />
        <Button
          onClick={() =>
            acceptInvitation.mutate({ invitationId: props.invitation.id })
          }
          disabled={isBusy || isLeaving}
        >
          {acceptInvitation.isPending ? <Spinner /> : null}
          {t("invitations.invitation.accept")}
        </Button>
        <Button
          variant="outline"
          disabled={isBusy || isLeaving}
          onClick={() =>
            rejectInvitation.mutate({ invitationId: props.invitation.id })
          }
        >
          {rejectInvitation.isPending ? <Spinner /> : null}
          {t("invitations.invitation.decline")}
        </Button>
        <QuietLink href={pathsConfig.dashboard.user.index}>
          {t("invitations.invitation.skip")}
        </QuietLink>
      </div>
    </AuthCard>
  );
};

/** Keeps a name in one script from reordering the sentence around it. */
const isolate = (name: string) => `\u2068${name}\u2069`;
