"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";

import { updateOrganizationSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { toast } from "@workspace/ui-web/toast";

import { useUnsavedSection } from "~/modules/common/forms/unsaved";
import { organization } from "~/modules/organization/lib/api";
import { onPromise } from "~/utils";

import { usePermission } from "../hooks/use-permission";

const HINT_ID = "organization-edit-name-hint";

/** The workspace name: a field of the page's one Save. */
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
    values: { name: activeOrganization?.name ?? "" },
    // A refetch never overwrites what is being typed.
    resetOptions: { keepDirtyValues: true },
  });
  const { isDirty, isSubmitting } = form.formState;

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
    // The field says it: a toast would cover the Save button.
    onError: () => undefined,
  });

  const handleSave = async () => {
    let isSaved = false;
    await form.handleSubmit(async (data) => {
      if (!permission.allowed) return;
      try {
        await updateOrganization.mutateAsync({ data, organizationId });
      } catch {
        form.setError("name", { type: "server" }, { shouldFocus: true });
        return;
      }
      form.reset(data, { keepDirtyValues: false });
      isSaved = true;
    })();
    return isSaved;
  };

  useUnsavedSection("name", {
    isDirty,
    save: handleSave,
    reset: () => form.reset(undefined, { keepDirtyValues: false }),
  });

  if (!activeOrganization) {
    return null;
  }

  const isDenied = !permission.isLoading && !permission.allowed;

  return (
    <form
      id="organization-edit-name-form"
      noValidate
      // Enter in the field saves too.
      onSubmit={onPromise(async (event: React.FormEvent) => {
        event.preventDefault();
        if (isDirty) await handleSave();
      })}
    >
      <Controller
        name="name"
        control={form.control}
        render={({ field, fieldState }) => (
          <Field
            data-invalid={fieldState.invalid}
            // The name starts where the page starts, whatever language it is
            // in. Chrome and Safari need the prefix, Firefox the plain word.
            className="[&>input]:[text-align:-webkit-match-parent]"
          >
            <FieldLabel htmlFor="organization-edit-name">
              {t("common:name")}
            </FieldLabel>
            <Input
              {...field}
              id="organization-edit-name"
              dir="auto"
              spellCheck={false}
              autoComplete="organization"
              required
              type="text"
              minLength={2}
              maxLength={32}
              aria-invalid={fieldState.invalid}
              aria-describedby={HINT_ID}
              readOnly={permission.isLoading || isSubmitting}
              disabled={isDenied}
              className="max-w-md [text-align:match-parent]"
            />
            {/* The error takes the hint's place: it says the same and more. */}
            {fieldState.error ? (
              <FieldError id={HINT_ID}>
                {fieldState.error.type === "server"
                  ? t("settings.saveError")
                  : t("name.edit.length")}
              </FieldError>
            ) : (
              <FieldDescription id={HINT_ID}>
                {isDenied
                  ? t("name.edit.missingPermission")
                  : t("name.edit.info")}
              </FieldDescription>
            )}
          </Field>
        )}
      />
    </form>
  );
};
