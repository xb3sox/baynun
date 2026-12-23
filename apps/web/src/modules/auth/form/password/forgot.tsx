"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useState, useEffect } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";

import { forgotPasswordSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { onPromise } from "~/utils";

import { auth } from "../../lib/api";

export const ForgotPasswordForm = () => {
  const { t } = useTranslation(["common", "auth"]);
  const form = useForm({
    resolver: standardSchemaResolver(forgotPasswordSchema),
    defaultValues: {
      email: "",
    },
  });

  const [sentTo, setSentTo] = useState("");
  const [editing, setEditing] = useState(true);
  const email = useWatch({ control: form.control, name: "email" });
  const [seconds, setSeconds] = useState(0);
  const waiting =
    seconds > 0 && email.trim().toLowerCase() === sentTo.toLowerCase();
  useEffect(() => {
    if (seconds < 1) return;
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  const forgetPassword = useMutation({
    ...auth.mutations.password.forget,
    onSuccess: (_, request) => {
      setSentTo(request.email);
      setEditing(false);
      setSeconds(60);
    },
  });

  return (
    <AnimatePresence mode="wait">
      {!editing ? (
        <motion.div
          className="mt-6 flex flex-col items-center justify-center gap-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          key="success"
        >
          <Icons.CheckCircle2
            className="text-success h-20 w-20"
            strokeWidth={1.2}
          />
          <h2
            role="status"
            className="text-center text-2xl font-semibold tracking-tight"
          >
            {t("account.password.forgot.success.title")}
          </h2>
          <p className="max-w-sm text-center text-balance">
            {t("account.password.forgot.success.description")}
          </p>
          <bdi className="text-sm font-medium wrap-anywhere">{sentTo}</bdi>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={forgetPassword.isPending}
              onClick={() => {
                forgetPassword.reset();
                form.reset({ email: sentTo });
                setEditing(true);
              }}
            >
              {t("auth:account.password.forgot.edit")}
            </Button>
            <Button
              type="button"
              disabled={seconds > 0 || forgetPassword.isPending}
              onClick={() =>
                forgetPassword.mutate({
                  email: sentTo,
                  redirectTo: pathsConfig.auth.updatePassword,
                })
              }
            >
              {seconds
                ? t("auth:account.password.forgot.wait", { seconds })
                : t("auth:account.password.forgot.resend")}
            </Button>
          </div>
          <span className="sr-only" role="status">
            {seconds === 0 ? t("auth:account.password.forgot.resend") : ""}
          </span>
          <TurboLink
            href={pathsConfig.auth.login}
            className="text-muted-foreground hover:text-primary -mt-1 inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
          >
            {t("login.cta")}
          </TurboLink>
        </motion.div>
      ) : (
        <motion.form
          method="post"
          id="forgot-password-form"
          noValidate
          onSubmit={onPromise(
            form.handleSubmit((data) =>
              waiting
                ? undefined
                : forgetPassword.mutateAsync({
                    ...data,
                    redirectTo: pathsConfig.auth.updatePassword,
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
                <FieldLabel htmlFor="forgot-password-email">
                  {t("email")}
                </FieldLabel>
                <Input
                  {...field}
                  id="forgot-password-email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  spellCheck={false}
                  required
                  aria-invalid={fieldState.invalid}
                  aria-describedby={
                    fieldState.invalid
                      ? "forgot-password-email-error"
                      : undefined
                  }
                  disabled={form.formState.isSubmitting}
                />
                {fieldState.invalid && (
                  <FieldError
                    id="forgot-password-email-error"
                    errors={[fieldState.error]}
                  />
                )}
              </Field>
            )}
          />

          <Button
            type="submit"
            className="w-full"
            size="lg"
            disabled={form.formState.isSubmitting || waiting}
          >
            {form.formState.isSubmitting ? (
              <Spinner />
            ) : waiting ? (
              t("auth:account.password.forgot.wait", { seconds })
            ) : (
              t("account.password.forgot.cta")
            )}
          </Button>

          <div className="flex items-center justify-center pt-2">
            <TurboLink
              href={pathsConfig.auth.login}
              className="text-muted-foreground hover:text-primary inline-flex min-h-11 items-center ps-2 text-sm font-medium underline underline-offset-4"
            >
              {t("account.password.forgot.back")}
            </TurboLink>
          </div>
        </motion.form>
      )}
    </AnimatePresence>
  );
};
