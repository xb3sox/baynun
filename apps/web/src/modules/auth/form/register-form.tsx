"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useSearchParams } from "next/navigation";
import { memo } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";

import {
  generateName,
  HEARD_FROM_OPTIONS,
  HEARD_FROM_OTHER_MAX_LENGTH,
  registerSchema,
} from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input, PasswordInput } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { onPromise } from "~/utils";

import { auth } from "../lib/api";

interface RegisterFormProps {
  readonly redirectTo?: string;
  readonly email?: string;
  /** From the invite link: lets the invited person set a password (#1030). */
  readonly inviteToken?: string;
  /** Invite-only sign-up (#1030): the answer must fit the uninvited too. */
  readonly isInviteOnly?: boolean;
}

export const RegisterForm = memo<RegisterFormProps>(
  ({
    redirectTo = pathsConfig.dashboard.user.index,
    email,
    inviteToken,
    isInviteOnly = false,
  }) => {
    const { t } = useTranslation(["common", "auth"]);

    const form = useForm({
      resolver: standardSchemaResolver(registerSchema),
      defaultValues: {
        email: email ?? "",
        password: "",
      },
    });

    const signUp = useMutation(auth.mutations.signUp.email);

    const heardFrom = useWatch({ control: form.control, name: "heardFrom" });
    const heardFromItems = HEARD_FROM_OPTIONS.map((value) => ({
      value,
      label: t(`auth:register.heardFrom.options.${value}`),
    }));

    return (
      <AnimatePresence mode="wait">
        {form.formState.isSubmitSuccessful ? (
          <motion.div
            className="my-6 flex flex-col items-center justify-center gap-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            key="success"
          >
            <Icons.CheckCircle2
              className="text-success h-20 w-20"
              strokeWidth={1.2}
            />
            <h2 className="text-center text-2xl font-semibold tracking-tight">
              {isInviteOnly
                ? t("auth:register.inviteOnly.sent.title")
                : t("register.success.title")}
            </h2>
            <p className="text-center">
              {isInviteOnly
                ? t("auth:register.inviteOnly.sent.description")
                : t("register.success.description")}
            </p>
            {isInviteOnly && (
              <TurboLink
                href={`${pathsConfig.auth.login}?${new URLSearchParams({ redirectTo })}`}
                className={buttonVariants({ variant: "outline" })}
              >
                {t("auth:register.inviteOnly.sent.signIn")}
              </TurboLink>
            )}
          </motion.div>
        ) : (
          <motion.form
            method="post"
            id="register-form"
            noValidate
            onSubmit={onPromise(
              form.handleSubmit((data) =>
                signUp.mutateAsync({
                  ...data,
                  name: generateName(data.email),
                  callbackURL: redirectTo,
                  ...(inviteToken ? { inviteToken } : {}),
                }),
              ),
            )}
            className="space-y-6"
            exit={{ opacity: 0 }}
            key="idle"
          >
            <Controller
              name="email"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="register-email">{t("email")}</FieldLabel>
                  <Input
                    {...field}
                    id="register-email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    spellCheck={false}
                    required
                    aria-invalid={fieldState.invalid}
                    aria-describedby={
                      fieldState.invalid ? "register-email-error" : undefined
                    }
                    disabled={form.formState.isSubmitting}
                  />
                  {fieldState.invalid && (
                    <FieldError id="register-email-error">
                      {field.value
                        ? t("auth:register.emailInvalid")
                        : t("auth:register.emailMissing")}
                    </FieldError>
                  )}
                </Field>
              )}
            />

            <Controller
              name="password"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="register-password">
                    {t("password")}
                  </FieldLabel>
                  <PasswordInput
                    {...field}
                    id="register-password"
                    autoComplete="new-password"
                    required
                    aria-invalid={fieldState.invalid}
                    aria-describedby={
                      fieldState.invalid
                        ? "register-password-error"
                        : "register-password-rule"
                    }
                    disabled={form.formState.isSubmitting}
                  />
                  {!fieldState.invalid && (
                    <p
                      id="register-password-rule"
                      className="text-muted-foreground text-sm"
                    >
                      {t("auth:register.passwordLength")}
                    </p>
                  )}
                  {fieldState.invalid && (
                    <FieldError id="register-password-error">
                      {field.value
                        ? t("auth:register.passwordLength")
                        : t("auth:register.passwordMissing")}
                    </FieldError>
                  )}
                </Field>
              )}
            />

            <Controller
              name="heardFrom"
              control={form.control}
              render={({ field }) => (
                <Field>
                  <FieldLabel htmlFor="register-heard-from">
                    {t("auth:register.heardFrom.label")}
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
                    disabled={form.formState.isSubmitting}
                  >
                    <SelectTrigger
                      id="register-heard-from"
                      className="w-full"
                      onBlur={field.onBlur}
                    >
                      <SelectValue
                        placeholder={t("auth:register.heardFrom.placeholder")}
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
                      {t("auth:register.heardFrom.otherLabel")}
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
                      disabled={form.formState.isSubmitting}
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

            <Button
              type="submit"
              className="w-full"
              size="lg"
              disabled={form.formState.isSubmitting}
            >
              {form.formState.isSubmitting ? <Spinner /> : t("register.cta")}
            </Button>
          </motion.form>
        )}
      </AnimatePresence>
    );
  },
);

RegisterForm.displayName = "RegisterForm";

export const RegisterCta = () => {
  const { t } = useTranslation("auth");
  const searchParams = useSearchParams();

  return (
    <div className="flex items-center justify-center pt-2">
      <div className="text-muted-foreground text-sm">
        {t("login.noAccount")}
        <TurboLink
          href={
            searchParams.size > 0
              ? `${pathsConfig.auth.register}?${searchParams.toString()}`
              : pathsConfig.auth.register
          }
          className="hover:text-primary inline-flex min-h-6 items-center ps-2 font-medium underline underline-offset-4"
        >
          {t("register.cta")}
        </TurboLink>
      </div>
    </div>
  );
};
