"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { canSubscriptionStillBill } from "@workspace/billing";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { billing } from "~/modules/billing/lib/api";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { DangerZoneItem } from "~/modules/common/layout/dashboard/settings-card";
import { TurboLink } from "~/modules/common/turbo-link";
import { TypedConfirmDialog } from "~/modules/common/typed-confirm/typed-confirm-dialog";
import { organization } from "~/modules/organization/lib/api";

import { usePermission } from "../hooks/use-permission";

export const DeleteOrganization = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t } = useTranslation("organization");
  const permission = usePermission({ organization: ["delete"] });

  const { data: activeOrganization } = useQuery(
    organization.queries.get({ id: organizationId }),
  );

  const hasDeletePermission = permission.allowed;

  const summary = useQuery({
    ...billing.queries.summary.get(organizationId),
    enabled: !!activeOrganization && hasDeletePermission,
  });

  const activeSubscriptions = useMemo(
    () =>
      summary.data?.flatMap((customer) =>
        customer.subscriptions.filter(canSubscriptionStillBill),
      ),
    [summary.data],
  );

  const canDelete = useMemo(() => {
    return (
      hasDeletePermission && !summary.isLoading && !activeSubscriptions?.length
    );
  }, [hasDeletePermission, summary.isLoading, activeSubscriptions]);

  if (!activeOrganization) {
    return null;
  }

  const subscriptionCount = activeSubscriptions?.length ?? 0;
  const blocker =
    !permission.isLoading && !hasDeletePermission ? (
      t("delete.blocker.missingPermission")
    ) : hasDeletePermission && subscriptionCount > 0 ? (
      <p className="flex items-start gap-2">
        <Icons.AlertTriangle
          aria-hidden
          className="text-warning mt-0.5 size-4 shrink-0"
        />
        <span>
          {t("delete.blocker.subscriptions.description", {
            count: subscriptionCount,
          })}{" "}
          <TurboLink
            href={
              pathsConfig.dashboard.organization(activeOrganization.slug)
                .settings.billing
            }
            className="text-primary underline underline-offset-4"
          >
            {t("billing.title")}
          </TurboLink>
        </span>
      </p>
    ) : null;

  return (
    <DangerZoneItem
      title={t("delete.title")}
      description={t("delete.description")}
      note={blocker}
      action={
        permission.isLoading ? (
          <Skeleton className="h-9 w-32" />
        ) : hasDeletePermission && !subscriptionCount ? (
          <ConfirmModal
            organizationId={activeOrganization.id}
            organizationName={activeOrganization.name}
            render={
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={!canDelete}
              >
                {t("delete.cta")}
              </Button>
            }
          />
        ) : null
      }
    />
  );
};

const ConfirmModal = ({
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

  const deleteOrganization = useMutation({
    ...organization.mutations.delete,
    onSuccess: () => {
      toast.add({ title: t("delete.success"), type: "success" });
      router.replace(pathsConfig.dashboard.user.index);
    },
  });

  return (
    <TypedConfirmDialog
      trigger={render}
      title={t("delete.title")}
      description={t("delete.disclaimer")}
      phrase={organizationName}
      confirmLabel={t("common:delete")}
      pending={deleteOrganization.isPending}
      onConfirm={() => deleteOrganization.mutate({ organizationId })}
    />
  );
};
