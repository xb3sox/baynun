"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { Controller, useForm } from "react-hook-form";

import { updateUserSchema } from "@workspace/auth";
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
import { onPromise } from "~/utils";

import { user } from "../../lib/api";

import type { User } from "@workspace/auth";

const HINT_ID = "user-edit-name-hint";

/** The person's name: a field of the page's one Save. */
export const EditName = ({ user: { name } }: { readonly user: User }) => {
  const { t } = useTranslation(["common", "auth"]);
  const router = useRouter();
  const form = useForm({
    resolver: standardSchemaResolver(updateUserSchema.pick({ name: true })),
    values: { name },
    // A refresh never overwrites what is being typed.
    resetOptions: { keepDirtyValues: true },
  });
  const { isDirty, isSubmitting } = form.formState;

  const updateUser = useMutation({
    ...user.mutations.update,
    onSuccess: () => {
      toast.add({ title: t("account.name.edit.success"), type: "success" });
      router.refresh();
    },
    // The field says it: a toast would cover the Save button.
    onError: () => undefined,
  });

  const handleSave = async () => {
    let isSaved = false;
    await form.handleSubmit(async (data) => {
      try {
        await updateUser.mutateAsync(data);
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

  return (
    <form
      id="user-edit-name-form"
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
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor="user-edit-name">{t("name")}</FieldLabel>
            <Input
              {...field}
              id="user-edit-name"
              dir="auto"
              autoComplete="name"
              spellCheck={false}
              required
              minLength={2}
              maxLength={32}
              type="text"
              readOnly={isSubmitting}
              className="max-w-md"
              aria-invalid={fieldState.invalid}
              aria-describedby={HINT_ID}
            />
            {/* The error takes the hint's place: it says the same and more. */}
            {fieldState.error ? (
              <FieldError id={HINT_ID}>
                {fieldState.error.type === "server"
                  ? t("account.saveError")
                  : t("account.name.edit.length")}
              </FieldError>
            ) : (
              <FieldDescription id={HINT_ID}>
                {t("account.name.edit.info")}
              </FieldDescription>
            )}
          </Field>
        )}
      />
    </form>
  );
};
