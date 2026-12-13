"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";

import { updateOrganizationSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardFooter,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { organization } from "~/modules/organization/lib/api";
import { onPromise } from "~/utils";

import { usePermission } from "../hooks/use-permission";

export const EditName = ({ organizationId }: { organizationId: string }) => {
  const { t } = useTranslation(["common", "organization"]);
  const permission = usePermission({ organization: ["update"] });

  const queryClient = useQueryClient();
  const { data: activeOrganization } = useQuery(
    organization.queries.get({ id: organizationId }),
  );

  const form = useForm({
    resolver: standardSchemaResolver(
      updateOrganizationSchema.pick({ name: true }),
    ),
    defaultValues: {
      name: activeOrganization?.name ?? "",
    },
  });

  const updateOrganization = useMutation({
    ...organization.mutations.update,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries(
          organization.queries.get({ id: organizationId }),
        ),
        ...(activeOrganization
          ? [
              queryClient.invalidateQueries(
                organization.queries.get({ slug: activeOrganization.slug }),
              ),
            ]
          : []),
      ]);
      toast.add({ title: t("name.edit.success"), type: "success" });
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
        <SettingsCardTitle>{t("common:name")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("name.edit.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent>
        <form
          id="organization-edit-name-form"
          onSubmit={onPromise(
            form.handleSubmit(async (data) => {
              if (!hasUpdatePermission) return;
              await updateOrganization.mutateAsync({ data, organizationId });
            }),
          )}
        >
          <Controller
            name="name"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid}>
                <FieldLabel htmlFor="organization-edit-name">
                  {t("common:name")}
                </FieldLabel>
                <Input
                  {...field}
                  id="organization-edit-name"
                  spellCheck={false}
                  required
                  type="text"
                  minLength={2}
                  maxLength={32}
                  aria-invalid={fieldState.invalid}
                  readOnly={permission.isLoading}
                  disabled={isDenied || form.formState.isSubmitting}
                  className="max-w-xs"
                />
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )}
          />
        </form>
      </SettingsCardContent>

      <SettingsCardFooter>
        {permission.isLoading ? (
          <Skeleton className="h-8 w-full" />
        ) : hasUpdatePermission ? (
          <>
            {t("name.edit.info")}
            <Button
              form="organization-edit-name-form"
              type="submit"
              size="sm"
              disabled={form.formState.isSubmitting}
            >
              {form.formState.isSubmitting ? (
                <Spinner className="size-4" />
              ) : (
                t("common:save")
              )}
            </Button>
          </>
        ) : (
          t("name.edit.missingPermission")
        )}
      </SettingsCardFooter>
    </SettingsCard>
  );
};
