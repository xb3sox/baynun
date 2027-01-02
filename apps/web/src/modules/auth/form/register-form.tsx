"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { Controller, useForm, useWatch } from "react-hook-form";

import {
  generateName,
  HEARD_FROM_OPTIONS,
  HEARD_FROM_OTHER_MAX_LENGTH,
  registerSchema,
} from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

import { onPromise } from "~/utils";

import { AFTER_SIGN_IN } from "../lib/after-sign-in";
import { auth } from "../lib/api";
import { shownInForm, useFormProblem } from "../lib/form-problem";
import { EmailField } from "./email-field";
import { NewPasswordField } from "./new-password-field";
import { FormError, SubmitButton } from "./parts";

interface RegisterFormProps {
  readonly redirectTo?: string;
  readonly email?: string;
  readonly onEmail?: (email: string) => void;
  /** From the invite link: lets the invited person set a password (#1030). */
  readonly inviteToken?: string;
  /** The email is the one the invitation was sent to. */
  readonly isInvited?: boolean;
  /** Asked right before the sign-up; `false` leaves it unsent. */
  readonly canSend?: () => Promise<boolean>;
  readonly onSent: (email: string) => void;
}

export const RegisterForm = ({
  redirectTo = AFTER_SIGN_IN,
  email,
  onEmail,
  inviteToken,
  isInvited,
  canSend,
  onSent,
}: RegisterFormProps) => {
  const { t } = useTranslation("auth");

  const form = useForm({
    resolver: standardSchemaResolver(registerSchema),
    defaultValues: {
      email: email ?? "",
      password: "",
    },
  });

  const signUp = useMutation({
    ...auth.mutations.signUp.email,
    ...shownInForm,
    onSuccess: (_, sent) => onSent(sent.email),
  });
  const problem = useFormProblem(signUp.error);
  const isSubmitting = signUp.isPending || form.formState.isSubmitting;

  const heardFrom = useWatch({ control: form.control, name: "heardFrom" });
  const heardFromItems = HEARD_FROM_OPTIONS.map((value) => ({
    value,
    label: t(`register.heardFrom.options.${value}`),
  }));

  return (
    <form
      method="post"
      id="register-form"
      noValidate
      onSubmit={onPromise(
        form.handleSubmit(async (data) => {
          if (isSubmitting) return;
          if (canSend && !(await canSend())) return;
          signUp.mutate({
            ...data,
            name: generateName(data.email),
            callbackURL: redirectTo,
            ...(inviteToken ? { inviteToken } : {}),
          });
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
            id="register-email"
            isInvalid={fieldState.invalid}
            isInvited={isInvited}
            disabled={isSubmitting}
          />
        )}
      />

      <Controller
        name="password"
        control={form.control}
        render={({ field, fieldState }) => (
          <NewPasswordField
            {...field}
            id="register-password"
            label={t("password")}
            isInvalid={fieldState.invalid}
            // About the password that was sent, not the one typed since.
            refusal={
              problem?.isPassword && field.value === signUp.variables?.password
                ? problem.message
                : undefined
            }
            disabled={isSubmitting}
          />
        )}
      />

      <Controller
        name="heardFrom"
        control={form.control}
        render={({ field }) => (
          <Field>
            <FieldLabel htmlFor="register-heard-from" className="gap-1">
              {t("register.heardFrom.question")}{" "}
              <span className="text-muted-foreground font-normal">
                {t("register.heardFrom.optional")}
              </span>
            </FieldLabel>
            <Select
              items={heardFromItems}
              value={field.value ?? null}
              onValueChange={(value) => {
                field.onChange(value ?? undefined);
                if (value !== "other") {
                  form.setValue("heardFromOther", undefined);
                }
              }}
              disabled={isSubmitting}
            >
              <SelectTrigger
                id="register-heard-from"
                className="w-full"
                onBlur={field.onBlur}
              >
                <SelectValue
                  placeholder={t("register.heardFrom.placeholder")}
                />
              </SelectTrigger>
              <SelectContent align="start">
                {heardFromItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
      />

      {heardFrom === "other" && (
        <Controller
          name="heardFromOther"
          control={form.control}
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="register-heard-from-other">
                {t("register.heardFrom.otherLabel")}
              </FieldLabel>
              <Input
                {...field}
                value={field.value ?? ""}
                id="register-heard-from-other"
                maxLength={HEARD_FROM_OTHER_MAX_LENGTH}
                autoComplete="off"
                aria-invalid={fieldState.invalid}
                aria-describedby={
                  fieldState.invalid
                    ? "register-heard-from-other-error"
                    : undefined
                }
                disabled={isSubmitting}
              />
              {fieldState.invalid && (
                <FieldError
                  id="register-heard-from-other-error"
                  errors={[fieldState.error]}
                />
              )}
            </Field>
          )}
        />
      )}

      <FormError message={problem?.isPassword ? undefined : problem?.message} />
      <SubmitButton isSubmitting={isSubmitting}>
        {t("register.cta")}
      </SubmitButton>
    </form>
  );
};
