"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { memo } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";

import { passwordLoginSchema } from "@workspace/auth";
import { localizeHref, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { PasswordInput } from "@workspace/ui-web/input";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { onPromise } from "~/utils";

import { TEXT_LINK } from "../../layout/auth-links";
import { AFTER_SIGN_IN } from "../../lib/after-sign-in";
import { auth } from "../../lib/api";
import { shownInForm, useFormProblem } from "../../lib/form-problem";
import { EmailField } from "../email-field";
import { CALM_FIELD, CALM_INPUT, FormError, SubmitButton } from "../parts";

const PASSWORD_ERROR = "password-login-password-error";

interface PasswordLoginFormProps {
  readonly redirectTo?: string;
  readonly email?: string;
  readonly onEmail?: (email: string) => void;
  readonly onTwoFactorRedirect?: () => void;
}

export const PasswordLoginForm = memo<PasswordLoginFormProps>(
  ({ redirectTo = AFTER_SIGN_IN, email, onEmail, onTwoFactorRedirect }) => {
    const { t, i18n } = useTranslation(["common", "auth"]);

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

    const typed = useWatch({ control: form.control });
    // About what was sent, not what was typed since.
    const wrong =
      problem?.isCredentials &&
      typed.email === signIn.variables?.email &&
      typed.password === signIn.variables?.password
        ? problem.message
        : undefined;

    return (
      <form
        method="post"
        id="password-login-form"
        noValidate
        onSubmit={onPromise(
          form.handleSubmit((data) => {
            if (!isSubmitting) {
              signIn.mutate({
                ...data,
                // The server sends them on: keep the page's language.
                callbackURL: localizeHref(redirectTo, i18n.language),
              });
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
              refusedBy={wrong && PASSWORD_ERROR}
              disabled={isSubmitting}
            />
          )}
        />

        <div className="relative">
          <Controller
            name="password"
            control={form.control}
            render={({ field, fieldState }) => {
              const missing = field.value
                ? t("auth:register.passwordLength")
                : t("auth:register.passwordMissing");
              const error = fieldState.invalid ? missing : wrong;
              return (
                <Field data-invalid={Boolean(error)} className={CALM_FIELD}>
                  <FieldLabel
                    htmlFor="password-login-password"
                    className="flex min-h-6 w-full items-center justify-between"
                  >
                    {t("password")}
                  </FieldLabel>
                  <PasswordInput
                    {...field}
                    id="password-login-password"
                    aria-invalid={Boolean(error)}
                    className={CALM_INPUT}
                    aria-describedby={error ? PASSWORD_ERROR : undefined}
                    autoComplete="current-password webauthn"
                    required
                    disabled={isSubmitting}
                  />
                  {error && (
                    <FieldError id={PASSWORD_ERROR}>{error}</FieldError>
                  )}
                </Field>
              );
            }}
          />

          <TurboLink
            href={pathsConfig.auth.forgotPassword}
            // On the label's line, with room for a finger around it.
            className={cn(
              TEXT_LINK,
              "absolute end-0 top-0 max-md:min-h-6 max-md:after:absolute max-md:after:inset-x-0 max-md:after:-top-3 max-md:after:-bottom-2",
            )}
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

        <FormError
          message={problem?.isCredentials ? undefined : problem?.message}
        />
        <SubmitButton isSubmitting={isSubmitting}>
          {t("login.cta")}
        </SubmitButton>
      </form>
    );
  },
);

PasswordLoginForm.displayName = "PasswordLoginForm";
