"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { useEffect } from "react";
import { Controller, useForm } from "react-hook-form";

import { emailOtpLoginSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";

import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import { onPromise } from "~/utils";

import { AFTER_SIGN_IN } from "../../lib/after-sign-in";
import { auth } from "../../lib/api";
import {
  isInviteRequired,
  shownInForm,
  useFormProblem,
} from "../../lib/form-problem";
import { keepRefusedEmail } from "../../lib/refused-email";
import { useEmailSend } from "../../lib/use-email-send";
import { CheckInbox } from "../check-inbox";
import { CodeInput, FormError, SubmitButton } from "../parts";

import type { EmailSend } from "../../lib/use-email-send";

/** Asks for a sign-in code by email. An address without an account gets one. */
export const useEmailCode = (onSent: (email: string) => void) =>
  useEmailSend(
    auth.mutations.emailOtp.sendVerificationOtp,
    (email) => ({ email, type: "sign-in" as const }),
    onSent,
  );

interface EmailCodeStepProps {
  readonly email: string;
  readonly send: EmailSend;
  readonly redirectTo?: string;
  /** Left out when the email is fixed by an invitation. */
  readonly onChangeEmail?: () => void;
}

/** The code from the email. */
export const EmailCodeStep = ({
  email,
  send,
  redirectTo = AFTER_SIGN_IN,
  onChangeEmail,
}: EmailCodeStepProps) => {
  const { t } = useTranslation(["auth", "common"]);
  const router = useLocaleRouter();
  const form = useForm({
    resolver: standardSchemaResolver(emailOtpLoginSchema),
    defaultValues: { email, otp: "" },
  });
  const signIn = useMutation({
    ...auth.mutations.signIn.emailOtp,
    onError: (error, { email: refused }) => {
      if (isInviteRequired(error)) keepRefusedEmail(refused);
      shownInForm.onError(error);
    },
    onSuccess: () => router.replace(redirectTo),
  });
  const problem = useFormProblem(signIn.error);
  const isSubmitting = signIn.isPending || signIn.isSuccess;

  // After a wrong code, start over.
  useEffect(() => {
    if (!signIn.isError) return;
    form.resetField("otp");
    form.setFocus("otp");
  }, [signIn.isError, form]);

  const handleSubmit = form.handleSubmit((data) => {
    if (!isSubmitting) signIn.mutate(data);
  });

  return (
    <CheckInbox
      title={t("login.magicLink.success.title")}
      sentTo={t("login.emailOtp.sentTo")}
      email={email}
      send={send}
      resendLabel={t("inbox.resendCode")}
      onChangeEmail={onChangeEmail}
      opensMail={false}
    >
      <form
        method="post"
        id="email-otp-verify-form"
        noValidate
        onSubmit={onPromise(handleSubmit)}
        className="flex flex-col gap-5"
      >
        <Controller
          name="otp"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="email-otp-login-otp" className="sr-only">
                {t("login.emailOtp.otpLabel")}
              </FieldLabel>
              <CodeInput
                {...field}
                id="email-otp-login-otp"
                aria-invalid={fieldState.invalid}
                aria-describedby={
                  fieldState.invalid ? "email-otp-login-otp-error" : undefined
                }
                disabled={isSubmitting}
                onComplete={onPromise(handleSubmit)}
              />
              {fieldState.invalid && (
                <FieldError id="email-otp-login-otp-error">
                  {t("login.codeIncomplete")}
                </FieldError>
              )}
            </Field>
          )}
        />
        <FormError message={problem?.message} />
        <SubmitButton isSubmitting={isSubmitting}>
          {t("login.cta")}
        </SubmitButton>
      </form>
    </CheckInbox>
  );
};
