"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import {
  AvatarForm,
  AvatarFormErrorMessage,
  AvatarFormInput,
  AvatarFormPreview,
  AvatarFormRemoveButton,
} from "~/modules/common/avatar-form";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardFooter,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { organization } from "~/modules/organization/lib/api";

import { usePermission } from "../hooks/use-permission";

export const EditLogo = ({ organizationId }: { organizationId: string }) => {
  const { t } = useTranslation(["common", "organization"]);
  const permission = usePermission({ organization: ["update"] });

  const queryClient = useQueryClient();
  const { data: activeOrganization } = useQuery(
    organization.queries.get({ id: organizationId }),
  );

  const updateOrganization = useMutation({
    ...organization.mutations.update,
    onSuccess: async () => {
      await queryClient.invalidateQueries(
        organization.queries.get({ id: organizationId }),
      );
    },
  });

  if (!activeOrganization) {
    return null;
  }

  const hasUpdatePermission = permission.allowed;
  const isDenied = !permission.isLoading && !hasUpdatePermission;

  return (
    <SettingsCard disabled={isDenied}>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("common:logo")}</SettingsCardTitle>
        <SettingsCardDescription className="whitespace-pre-line">
          {t("logo.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent>
        <AvatarForm
          id={activeOrganization.id}
          scope="organization"
          image={activeOrganization.logo}
          update={(image) =>
            updateOrganization.mutateAsync({
              data: { logo: image ?? "" },
              organizationId: activeOrganization.id,
            })
          }
        >
          <div className="relative w-fit">
            <AvatarFormInput
              onUpload={async () => {
                toast.add({ title: t("logo.update.success"), type: "success" });
                await Promise.all([
                  queryClient.invalidateQueries(
                    organization.queries.get({ id: activeOrganization.id }),
                  ),
                  queryClient.invalidateQueries(
                    organization.queries.get({ slug: activeOrganization.slug }),
                  ),
                ]);
              }}
              disabled={!hasUpdatePermission}
            >
              <AvatarFormPreview
                fallback={
                  <span className="text-muted-foreground text-3xl uppercase">
                    {activeOrganization.name.charAt(0)}
                  </span>
                }
              />
            </AvatarFormInput>

            {hasUpdatePermission && (
              <AvatarFormRemoveButton
                onRemove={async () => {
                  toast.add({
                    title: t("logo.remove.success"),
                    type: "success",
                  });
                  await Promise.all([
                    queryClient.invalidateQueries(
                      organization.queries.get({ id: activeOrganization.id }),
                    ),
                    queryClient.invalidateQueries(
                      organization.queries.get({
                        slug: activeOrganization.slug,
                      }),
                    ),
                  ]);
                }}
              />
            )}
          </div>
          <AvatarFormErrorMessage className="mt-1" />
        </AvatarForm>
      </SettingsCardContent>

      <SettingsCardFooter>
        {permission.isLoading ? (
          <Skeleton className="h-5 w-full" />
        ) : hasUpdatePermission ? (
          t("logo.info")
        ) : (
          t("logo.missingPermission")
        )}
      </SettingsCardFooter>
    </SettingsCard>
  );
};
