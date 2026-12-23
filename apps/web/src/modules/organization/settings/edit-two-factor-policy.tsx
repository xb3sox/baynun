"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { isBlockedByTwoFactorPolicy } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardFooter,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { TurboLink } from "~/modules/common/turbo-link";
import { organization } from "~/modules/organization/lib/api";

import { usePermission } from "../hooks/use-permission";

/** Workspace "require 2FA for owners and admins" policy (issue #151). */
export const EditTwoFactorPolicy = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const permission = usePermission({ organization: ["update"] });
  const { data: session } = authClient.useSession();
  const queryClient = useQueryClient();
  const query = organization.queries.twoFactorPolicy(organizationId);
  const { data } = useQuery(query);

  const update = useMutation({
    ...organization.mutations.updateTwoFactorPolicy,
    onSuccess: async ({ requireTwoFactor }) => {
      await queryClient.invalidateQueries({ queryKey: query.queryKey });
      toast.add({
        title: t(
          requireTwoFactor
            ? "twoFactorPolicy.edit.enabled"
            : "twoFactorPolicy.edit.disabled",
        ),
        type: "success",
      });
    },
    onError: () => {
      toast.add({ title: t("common:error.general"), type: "error" });
    },
  });

  if (!data) return null;

  const { role } = permission;
  const hasUpdatePermission = permission.allowed;
  const hasTwoFactor = session?.user.twoFactorEnabled ?? false;
  const isBlocked =
    !!role &&
    isBlockedByTwoFactorPolicy({
      required: data.requireTwoFactor,
      role,
      twoFactorEnabled: hasTwoFactor,
    });
  // Turning it on needs your own 2FA first (the server refuses otherwise).
  const canEnable = hasTwoFactor || data.requireTwoFactor;
  const isDisabled =
    !hasUpdatePermission || isBlocked || !canEnable || update.isPending;
  const securityPath = pathsConfig.dashboard.user.settings.security;

  return (
    <SettingsCard disabled={!permission.isLoading && !hasUpdatePermission}>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("twoFactorPolicy.edit.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("twoFactorPolicy.edit.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {(isBlocked || (hasUpdatePermission && !canEnable)) && (
          <TurboLink href={securityPath} className="group">
            <Alert
              variant={isBlocked ? "destructive" : "default"}
              className="transition-colors"
            >
              <Icons.AlertTriangle />
              <AlertTitle>{t("twoFactorPolicy.edit.enableLink")}</AlertTitle>
              <AlertDescription>
                {t(
                  isBlocked
                    ? "twoFactorPolicy.edit.blocked"
                    : "twoFactorPolicy.edit.enableYourselfFirst",
                )}
              </AlertDescription>
            </Alert>
          </TurboLink>
        )}
        <Field orientation="horizontal">
          <Switch
            aria-label={t("twoFactorPolicy.edit.label")}
            id="organization-require-two-factor"
            checked={data.requireTwoFactor}
            disabled={isDisabled}
            onCheckedChange={(checked) =>
              update.mutate({ id: organizationId, requireTwoFactor: checked })
            }
          />
          <FieldLabel htmlFor="organization-require-two-factor">
            {t("twoFactorPolicy.edit.label")}
          </FieldLabel>
        </Field>
      </SettingsCardContent>
      <SettingsCardFooter>
        {permission.isLoading ? (
          <Skeleton className="h-5 w-full" />
        ) : hasUpdatePermission ? (
          t("twoFactorPolicy.edit.info")
        ) : (
          t("twoFactorPolicy.edit.missingPermission")
        )}
      </SettingsCardFooter>
    </SettingsCard>
  );
};
