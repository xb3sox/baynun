"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { memo } from "react";
import { Controller, useForm } from "react-hook-form";

import { updatePasswordSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { PasswordInput } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { TurboLink } from "~/modules/common/turbo-link";
import { onPromise } from "~/utils";

import { auth } from "../../lib/api";

interface UpdatePasswordFormProps {
  readonly token?: string;
}

export const UpdatePasswordForm = memo<UpdatePasswordFormProps>(({ token }) => {
  const { t } = useTranslation("auth");
  const router = useLocaleRouter();
  const form = useForm({
    resolver: standardSchemaResolver(updatePasswordSchema),
    defaultValues: {
      password: "",
    },
  });

  const resetPassword = useMutation({
    ...auth.mutations.password.reset,
    onSuccess: () => {
      router.replace(pathsConfig.auth.login);
    },
  });

  return (
    <form
      method="post"
      id="update-password-form"
      noValidate
      onSubmit={onPromise(
        form.handleSubmit((data) =>
          resetPassword.mutateAsync({
            newPassword: data.password,
            token,
          }),
        ),
      )}
      className="space-y-6"
    >
      <Controller
        name="password"
        control={form.control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor="update-password-password">
              {t("password")}
            </FieldLabel>
            <PasswordInput
              {...field}
              id="update-password-password"
              autoComplete="new-password"
              required
              aria-invalid={fieldState.invalid}
              aria-describedby={
                fieldState.invalid
                  ? "update-password-hint update-password-password-error"
                  : "update-password-hint"
              }
              disabled={form.formState.isSubmitting}
            />
            <p
              className="text-muted-foreground text-sm"
              id="update-password-hint"
            >
              {t("account.password.update.description")}
            </p>
            {fieldState.invalid && (
              <FieldError
                id="update-password-password-error"
                errors={[fieldState.error]}
              />
            )}
          </Field>
        )}
      />

      {resetPassword.isError && (
        <TurboLink
          className="text-primary underline"
          href={pathsConfig.auth.forgotPassword}
        >
          {t("account.password.update.newLink")}
        </TurboLink>
      )}
      <Button
        type="submit"
        className="w-full"
        size="lg"
        disabled={form.formState.isSubmitting}
      >
        {form.formState.isSubmitting ? (
          <Spinner />
        ) : (
          t("account.password.update.cta")
        )}
      </Button>
    </form>
  );
});

UpdatePasswordForm.displayName = "UpdatePasswordForm";
