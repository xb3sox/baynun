"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Controller, useForm, useWatch } from "react-hook-form";

import { changePasswordSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { PasswordInput } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { auth } from "~/modules/auth/lib/api";
import { shownInForm, useFormProblem } from "~/modules/auth/lib/form-problem";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { FieldsSkeleton } from "~/modules/common/states/skeletons";
import { TurboLink } from "~/modules/common/turbo-link";
import { isWrongPassword } from "~/modules/user/lib/problem";
import { onPromise } from "~/utils";

export const EditPassword = () => {
  const { t } = useTranslation(["common", "auth"]);
  const session = authClient.useSession();
  const userId = session.data?.user.id;
  const accounts = useQuery({
    ...auth.queries.accounts.getAll(userId),
    enabled: !!userId,
  });
  const hasPassword = accounts.data?.some(
    ({ providerId }) => providerId === "credential",
  );

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("password")}</SettingsCardTitle>
        {accounts.data ? (
          <SettingsCardDescription>
            {hasPassword
              ? t("account.password.update.signsOut")
              : t("account.password.update.none")}
          </SettingsCardDescription>
        ) : null}
      </SettingsCardHeader>

      <SettingsCardContent>
        {accounts.isPending ? (
          <FieldsSkeleton fields={2} />
        ) : !accounts.data ? (
          <LoadErrorRow
            title={t("account.loadError")}
            retryLabel={t("tryAgain")}
            onRetry={() => void accounts.refetch()}
          />
        ) : hasPassword ? (
          <PasswordForm />
        ) : (
          // The same email that resets a password sets the first one.
          <Button
            variant="outline"
            nativeButton={false}
            render={<TurboLink href={pathsConfig.auth.forgotPassword} />}
          >
            {t("account.password.set")}
          </Button>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
};

function PasswordForm() {
  const { t } = useTranslation(["common", "auth"]);
  const form = useForm({
    resolver: standardSchemaResolver(changePasswordSchema),
    defaultValues: { password: "", newPassword: "" },
  });
  const [password, newPassword] = useWatch({
    control: form.control,
    name: ["password", "newPassword"],
  });

  const changePassword = useMutation({
    ...auth.mutations.password.change,
    onSuccess: () => {
      toast.add({
        title: t("account.password.update.success"),
        type: "success",
      });
      form.reset();
    },
    onError: (error: Error) => {
      shownInForm.onError(error);
      form.setFocus(isWrongPassword(error) ? "password" : "newPassword");
    },
  });
  const isWrong = isWrongPassword(changePassword.error);
  const problem = useFormProblem(changePassword.error);

  return (
    <form
      method="post"
      id="user-edit-password-form"
      noValidate
      className="flex max-w-md flex-col items-start gap-4"
      onSubmit={onPromise(
        form.handleSubmit((data) => {
          changePassword.mutate({
            ...data,
            currentPassword: data.password,
            revokeOtherSessions: true,
          });
        }),
      )}
    >
      <Controller
        name="password"
        control={form.control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid || isWrong}>
            <FieldLabel htmlFor="user-current-password">
              {t("currentPassword")}
            </FieldLabel>
            <PasswordInput
              {...field}
              onChange={(event) => {
                if (changePassword.isError) changePassword.reset();
                field.onChange(event);
              }}
              id="user-current-password"
              autoComplete="current-password"
              required
              aria-invalid={fieldState.invalid || isWrong}
              aria-describedby="user-current-password-error"
              readOnly={changePassword.isPending}
            />
            {/* Too short to be a password here is a wrong one too. */}
            {fieldState.invalid || isWrong ? (
              <FieldError id="user-current-password-error">
                {t("account.password.wrong")}
              </FieldError>
            ) : null}
          </Field>
        )}
      />

      <Controller
        name="newPassword"
        control={form.control}
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid || (!!problem && !isWrong)}>
            <FieldLabel htmlFor="user-new-password">
              {t("newPassword")}
            </FieldLabel>
            <PasswordInput
              {...field}
              onChange={(event) => {
                if (changePassword.isError) changePassword.reset();
                field.onChange(event);
              }}
              id="user-new-password"
              autoComplete="new-password"
              required
              aria-invalid={fieldState.invalid || (!!problem && !isWrong)}
              aria-describedby="user-new-password-hint"
              readOnly={changePassword.isPending}
            />
            {fieldState.invalid ? (
              <FieldError id="user-new-password-hint">
                {t("account.password.update.description")}
              </FieldError>
            ) : problem && !isWrong ? (
              <FieldError id="user-new-password-hint">
                {problem.message}
              </FieldError>
            ) : (
              <FieldDescription id="user-new-password-hint">
                {t("account.password.update.description")}
              </FieldDescription>
            )}
          </Field>
        )}
      />

      <Button
        type="submit"
        variant="outline"
        disabled={!password || !newPassword || changePassword.isPending}
      >
        {changePassword.isPending ? <Spinner /> : null}
        {t("account.password.update.cta")}
      </Button>
    </form>
  );
}
