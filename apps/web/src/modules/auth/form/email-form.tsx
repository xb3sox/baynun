"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { Controller, useForm, useWatch } from "react-hook-form";

import { magicLinkLoginSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";

import { onPromise } from "~/utils";

import { EmailField } from "./email-field";
import { FormError, SubmitButton } from "./parts";

import type { EmailSend } from "../lib/use-email-send";

interface EmailFormProps {
  /** Starts the ids: `<id>-form`, `<id>-email`. */
  readonly id: string;
  readonly email?: string;
  readonly send: EmailSend;
  /** Hands over what was typed, so another way in can start with it. */
  readonly onEmail?: (email: string) => void;
  /** The email is the one an invitation was sent to. */
  readonly isInvited?: boolean;
  readonly children: React.ReactNode;
}

/** One address and a button: a sign-in link, a code or a reset link. */
export const EmailForm = ({
  id,
  email,
  send,
  onEmail,
  isInvited,
  children,
}: EmailFormProps) => {
  const { t } = useTranslation("auth");
  const form = useForm({
    resolver: standardSchemaResolver(magicLinkLoginSchema),
    defaultValues: { email: email ?? "" },
  });
  const typed = useWatch({ control: form.control, name: "email" });
  const seconds = send.wait.secondsFor(typed);

  return (
    <form
      method="post"
      id={`${id}-form`}
      noValidate
      onSubmit={onPromise(
        form.handleSubmit((data) => {
          if (seconds === 0 && !send.isPending) send.send(data.email);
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
            id={`${id}-email`}
            isInvalid={fieldState.invalid}
            isInvited={isInvited}
            disabled={send.isPending}
          />
        )}
      />
      <FormError message={send.problem?.message} />
      <SubmitButton isSubmitting={send.isPending} disabled={seconds > 0}>
        {seconds > 0 ? t("inbox.resendIn", { count: seconds }) : children}
      </SubmitButton>
    </form>
  );
};
