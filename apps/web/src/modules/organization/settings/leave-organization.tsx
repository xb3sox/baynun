"use client";

import { useMutation, useQuery } from "@tanstack/react-query";

import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { DangerZoneItem } from "~/modules/common/layout/dashboard/settings-card";
import { TypedConfirmDialog } from "~/modules/common/typed-confirm/typed-confirm-dialog";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { organization } from "~/modules/organization/lib/api";

export const LeaveOrganization = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t } = useTranslation("organization");
  const { activeMember, isMemberLoading } = useActiveOrganization();
  const session = authClient.useSession();
  const userId = session.data?.user.id;
  const isOwner = activeMember?.role === MemberRole.OWNER;

  const { data: activeOrganization } = useQuery(
    organization.queries.get({ id: organizationId }),
  );

  const { data: canLeave, isLoading: isChecking } = useQuery({
    ...organization.queries.canLeave({ id: organizationId, userId }),
    enabled: isOwner && !!userId,
  });

  const canCurrentMemberLeave = !isOwner || canLeave?.allowed === true;

  if (!activeOrganization) {
    return null;
  }

  // Nothing is refused before the role is known.
  const isLoading = isMemberLoading || isChecking;

  return (
    <DangerZoneItem
      title={t("leave.title")}
      description={t("leave.description")}
      note={
        isLoading || canCurrentMemberLeave
          ? null
          : t("leave.cannotLeaveAsOnlyOwner")
      }
      action={
        isLoading ? (
          <Skeleton className="h-9 w-36 max-md:h-11" />
        ) : canCurrentMemberLeave ? (
          <ConfirmLeaveModal
            organizationId={activeOrganization.id}
            organizationName={activeOrganization.name}
            render={
              <Button variant="destructive-outline">{t("leave.cta")}</Button>
            }
          />
        ) : null
      }
    />
  );
};

const ConfirmLeaveModal = ({
  render,
  organizationId,
  organizationName,
}: {
  render: React.ReactElement;
  organizationId: string;
  organizationName: string;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const router = useLocaleRouter();
  const { refetch } = authClient.useListOrganizations();

  const leaveOrganization = useMutation({
    ...organization.mutations.leave,
    onSuccess: async () => {
      await refetch();
      toast.add({ title: t("leave.success"), type: "success" });
      router.replace(pathsConfig.dashboard.user.index);
    },
  });

  return (
    <TypedConfirmDialog
      trigger={render}
      title={t("leave.title")}
      description={t("leave.disclaimer")}
      phrase={organizationName}
      confirmLabel={t("common:leave")}
      pending={leaveOrganization.isPending}
      onConfirm={() => leaveOrganization.mutate({ organizationId })}
    />
  );
};
