"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { useEffect } from "react";
import { Controller, useForm } from "react-hook-form";

import {
  backupCodeVerificationSchema,
  otpVerificationSchema,
  SecondFactor,
} from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";

import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { onPromise } from "~/utils";

import { AFTER_SIGN_IN } from "../lib/after-sign-in";
import { auth } from "../lib/api";
import { shownInForm, useFormProblem } from "../lib/form-problem";
import { CodeInput, FormError, SubmitButton } from "./parts";

const FACTORS = {
  [SecondFactor.TOTP]: {
    id: "two-factor-totp",
    codeId: "two-factor-totp-code",
    schema: otpVerificationSchema,
    mutation: auth.mutations.twoFactor.totp.verify,
  },
  [SecondFactor.BACKUP_CODE]: {
    id: "two-factor-backup-code",
    codeId: "two-factor-backup-code",
    schema: backupCodeVerificationSchema,
    mutation: auth.mutations.twoFactor.backupCodes.verify,
  },
} as const;

interface TwoFactorFormProps {
  readonly factor: SecondFactor;
  readonly redirectTo?: string;
}

/** The second step: a code from the app, or one of the recovery codes. */
export const TwoFactorForm = ({
  factor,
  redirectTo = AFTER_SIGN_IN,
}: TwoFactorFormProps) => {
  const { t } = useTranslation(["common", "auth"]);
  const router = useLocaleRouter();
  const { id, codeId, schema } = FACTORS[factor];
  const isTotp = factor === SecondFactor.TOTP;

  const form = useForm({
    resolver: standardSchemaResolver(schema),
    defaultValues: { code: "", trustDevice: false },
  });
  const options = {
    ...shownInForm,
    onSuccess: () => router.replace(redirectTo),
  };
  const totp = useMutation({ ...FACTORS.totp.mutation, ...options });
  const backupCode = useMutation({
    ...FACTORS.backupCode.mutation,
    ...options,
  });
  const verify = isTotp ? totp : backupCode;
  const problem = useFormProblem(verify.error);
  const isSubmitting = verify.isPending || verify.isSuccess;

  // After a wrong code, start over.
  useEffect(() => {
    if (!verify.isError) return;
    form.resetField("code");
    form.setFocus("code");
  }, [verify.isError, form]);

  const handleSubmit = form.handleSubmit((data) => {
    if (!isSubmitting) verify.mutate(data);
  });

  return (
    <form
      method="post"
      id={`${id}-form`}
      noValidate
      onSubmit={onPromise(handleSubmit)}
      className="flex flex-col gap-5"
    >
      <Controller
        name="code"
        control={form.control}
        render={({ field, fieldState }) => {
          const props = {
            ...field,
            id: codeId,
            disabled: isSubmitting,
            "aria-invalid": fieldState.invalid,
            "aria-describedby": fieldState.invalid
              ? `${codeId}-error`
              : undefined,
          };
          return (
            <Field data-invalid={fieldState.invalid}>
              <FieldLabel
                htmlFor={codeId}
                className={isTotp ? "sr-only" : undefined}
              >
                {isTotp
                  ? t("code")
                  : t("auth:login.twoFactor.backupCode.label")}
              </FieldLabel>
              {isTotp ? (
                <CodeInput {...props} onComplete={onPromise(handleSubmit)} />
              ) : (
                <Input
                  {...props}
                  dir="ltr"
                  autoFocus
                  autoCapitalize="none"
                  autoComplete="one-time-code"
                  spellCheck={false}
                  className="font-mono"
                />
              )}
              {fieldState.invalid && (
                <FieldError id={`${codeId}-error`}>
                  {isTotp
                    ? t("auth:login.codeIncomplete")
                    : t("auth:login.twoFactor.backupCode.incomplete")}
                </FieldError>
              )}
            </Field>
          );
        }}
      />

      <Controller
        name="trustDevice"
        control={form.control}
        render={({ field }) => (
          <Field orientation="horizontal">
            <Checkbox
              id={`${id}-trust-device`}
              name={field.name}
              checked={field.value}
              onCheckedChange={field.onChange}
              disabled={isSubmitting}
            />
            <FieldLabel htmlFor={`${id}-trust-device`}>
              {t("auth:login.twoFactor.trustDevice")}
            </FieldLabel>
          </Field>
        )}
      />

      <FormError message={problem?.message} />
      <SubmitButton isSubmitting={isSubmitting}>{t("verify")}</SubmitButton>
    </form>
  );
};
