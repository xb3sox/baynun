"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";

import { updatePasswordSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { onPromise } from "~/utils";

import { QuietLink } from "../../layout/auth-links";
import { auth } from "../../lib/api";
import { shownInForm, useFormProblem } from "../../lib/form-problem";
import { NewPasswordField } from "../new-password-field";
import { FormError, SubmitButton } from "../parts";

interface UpdatePasswordFormProps {
  readonly token: string;
}

export const UpdatePasswordForm = ({ token }: UpdatePasswordFormProps) => {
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
    ...shownInForm,
    onSuccess: () => {
      toast.add({ title: t("login.passwordChanged"), type: "success" });
      router.replace(pathsConfig.auth.login);
    },
  });
  const problem = useFormProblem(resetPassword.error);
  const isSubmitting = resetPassword.isPending || resetPassword.isSuccess;

  return (
    <form
      method="post"
      id="update-password-form"
      noValidate
      onSubmit={onPromise(
        form.handleSubmit((data) => {
          if (isSubmitting) return;
          resetPassword.mutate({ newPassword: data.password, token });
        }),
      )}
      className="flex flex-col gap-5"
    >
      <Controller
        name="password"
        control={form.control}
        render={({ field, fieldState }) => (
          <NewPasswordField
            {...field}
            id="update-password-password"
            label={t("newPassword")}
            isInvalid={fieldState.invalid}
            // About the password that was sent, not the one typed since.
            refusal={
              problem?.isPassword &&
              field.value === resetPassword.variables?.newPassword
                ? problem.message
                : undefined
            }
            disabled={isSubmitting}
          />
        )}
      />

      {problem && !problem.isPassword && (
        <div className="flex flex-col gap-1">
          <FormError message={problem.message} />
          <QuietLink
            className="self-start"
            href={pathsConfig.auth.forgotPassword}
          >
            {t("account.password.update.newLink")}
          </QuietLink>
        </div>
      )}
      <SubmitButton isSubmitting={isSubmitting}>
        {t("account.password.update.cta")}
      </SubmitButton>
    </form>
  );
};
