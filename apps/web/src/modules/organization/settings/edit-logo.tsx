"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import {
  AvatarForm,
  AvatarFormErrorMessage,
  AvatarFormInput,
  AvatarFormPreview,
  AvatarFormRemoveButton,
} from "~/modules/common/avatar-form";
import { WorkspaceLogo } from "~/modules/common/records/workspace-logo";
import { organization } from "~/modules/organization/lib/api";

import { usePermission } from "../hooks/use-permission";

/** The workspace logo. It saves as soon as a picture is chosen or removed. */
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
    // The picture form shows the error.
    onError: () => undefined,
  });

  if (!activeOrganization) {
    return null;
  }

  const handleSaved = async (message: string) => {
    toast.add({ title: message, type: "success" });
    await Promise.all([
      queryClient.invalidateQueries(
        organization.queries.get({ id: activeOrganization.id }),
      ),
      queryClient.invalidateQueries(
        organization.queries.get({ slug: activeOrganization.slug }),
      ),
    ]);
  };

  const isDenied = !permission.isLoading && !permission.allowed;

  return (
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
      <div className="flex items-start gap-4">
        <AvatarFormPreview
          // The hairline gives a white or a black logo its edge.
          className="after:border-foreground/10 size-14 rounded-[10px] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:border"
          fallback={<WorkspaceLogo name={activeOrganization.name} size={56} />}
        />
        {isDenied ? null : (
          <div className="flex min-w-0 flex-col gap-2">
            {permission.isLoading ? (
              <Skeleton className="h-9 w-28 max-md:h-11" />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <AvatarFormInput
                  aria-label={t("logo.upload")}
                  onUpload={() => handleSaved(t("logo.update.success"))}
                  className={cn(
                    buttonVariants({ variant: "outline" }),
                    "has-focus-visible:outline-ring relative has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-solid",
                  )}
                >
                  {t("logo.upload")}
                </AvatarFormInput>
                <AvatarFormRemoveButton
                  variant="ghost"
                  size="default"
                  aria-label={t("common:ui.removeItem", {
                    label: t("common:logo"),
                  })}
                  onRemove={() => handleSaved(t("logo.remove.success"))}
                >
                  {t("common:remove")}
                </AvatarFormRemoveButton>
              </div>
            )}
            <p className="text-muted-foreground text-sm">{t("logo.info")}</p>
            <AvatarFormErrorMessage />
          </div>
        )}
      </div>
    </AvatarForm>
  );
};
