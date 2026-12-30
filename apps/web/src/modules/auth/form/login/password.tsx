"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { memo } from "react";
import { Controller, useForm } from "react-hook-form";

import { passwordLoginSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { PasswordInput } from "@workspace/ui-web/input";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { onPromise } from "~/utils";

import { AFTER_SIGN_IN } from "../../lib/after-sign-in";
import { auth } from "../../lib/api";
import { shownInForm, useFormProblem } from "../../lib/form-problem";
import { EmailField } from "../email-field";
import { FormError, SubmitButton } from "../parts";

interface PasswordLoginFormProps {
  readonly redirectTo?: string;
  readonly email?: string;
  readonly onEmail?: (email: string) => void;
  readonly onTwoFactorRedirect?: () => void;
}

export const PasswordLoginForm = memo<PasswordLoginFormProps>(
  ({ redirectTo = AFTER_SIGN_IN, email, onEmail, onTwoFactorRedirect }) => {
    const { t } = useTranslation(["common", "auth"]);

    const form = useForm({
      resolver: standardSchemaResolver(passwordLoginSchema),
      defaultValues: {
        rememberMe: true,
        email: email ?? "",
        password: "",
      },
    });

    const signIn = useMutation({
      ...auth.mutations.signIn.email,
      ...shownInForm,
      onSuccess: (ctx) => {
        if ("twoFactorRedirect" in ctx) {
          return onTwoFactorRedirect?.();
        }
      },
    });

    const problem = useFormProblem(signIn.error);
    // Stays busy until the browser has left for the next page.
    const isSubmitting = signIn.isPending || signIn.isSuccess;

    return (
      <form
        method="post"
        id="password-login-form"
        noValidate
        onSubmit={onPromise(
          form.handleSubmit((data) => {
            if (!isSubmitting) {
              signIn.mutate({ ...data, callbackURL: redirectTo });
            }
          }),
        )}
        className="flex flex-col gap-5"
      >
        <Controller
          name="email"
          control={form.control}
          render={({ field, fieldState }) => (
            <EmailField
              {...field}
              onBlur={() => {
                field.onBlur();
                onEmail?.(field.value);
              }}
              id="password-login-email"
              autoComplete="email webauthn"
              isInvalid={fieldState.invalid}
              disabled={isSubmitting}
            />
          )}
        />

        <div className="relative">
          <Controller
            name="password"
            control={form.control}
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid}>
                <FieldLabel
                  htmlFor="password-login-password"
                  className="flex min-h-6 w-full items-center justify-between"
                >
                  {t("password")}
                </FieldLabel>
                <PasswordInput
                  {...field}
                  id="password-login-password"
                  aria-invalid={fieldState.invalid}
                  aria-describedby={
                    fieldState.invalid
                      ? "password-login-password-error"
                      : undefined
                  }
                  autoComplete="current-password webauthn"
                  required
                  disabled={isSubmitting}
                />
                {fieldState.invalid && (
                  <FieldError id="password-login-password-error">
                    {field.value
                      ? t("auth:register.passwordLength")
                      : t("auth:register.passwordMissing")}
                  </FieldError>
                )}
              </Field>
            )}
          />

          <TurboLink
            href={pathsConfig.auth.forgotPassword}
            className="text-muted-foreground hover:text-foreground focus-visible:outline-ring absolute end-0 top-0 inline-flex min-h-6 items-center rounded-sm text-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {t("account.password.forgot.label")}
          </TurboLink>
        </div>

        <Controller
          name="rememberMe"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field
              orientation="horizontal"
              data-invalid={fieldState.invalid}
              className="ms-px -mt-2 items-center"
            >
              <Checkbox
                id="password-login-remember-me"
                name={field.name}
                checked={field.value}
                onCheckedChange={field.onChange}
                disabled={isSubmitting}
                aria-invalid={fieldState.invalid}
              />
              <FieldLabel htmlFor="password-login-remember-me">
                {t("rememberMe")}
              </FieldLabel>
            </Field>
          )}
        />

        <FormError message={problem?.message} />
        <SubmitButton isSubmitting={isSubmitting}>
          {t("login.cta")}
        </SubmitButton>
      </form>
    );
  },
);

PasswordLoginForm.displayName = "PasswordLoginForm";
