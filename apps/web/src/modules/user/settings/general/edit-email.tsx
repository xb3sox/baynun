"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useMutation } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";

import { emailSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { auth } from "~/modules/auth/lib/api";
import { shownInForm, useFormProblem } from "~/modules/auth/lib/form-problem";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { onPromise } from "~/utils";

import { EMAIL_CHANGE_PAGE } from "../../account-links/paths";

import type { User } from "@workspace/auth";

const HINT_ID = "user-edit-email-hint";

/**
 * The address the person signs in with. It has its own button, not the page's
 * Save: nothing changes until the new address is confirmed.
 */
export const EditEmail = ({ user }: { readonly user: User }) => {
  const { t, i18n } = useTranslation(["common", "auth"]);
  const form = useForm({
    resolver: standardSchemaResolver(emailSchema),
    values: { email: user.email },
    resetOptions: { keepDirtyValues: true },
  });

  const sendVerification = useMutation({
    ...auth.mutations.email.sendVerification,
    onSuccess: () => {
      toast.add({
        title: t("account.email.confirm.email.sent"),
        type: "success",
      });
    },
  });

  const changeEmail = useMutation({
    ...auth.mutations.email.change,
    onSuccess: () => {
      // The old address still counts until the new one is confirmed.
      form.reset({ email: user.email }, { keepDirtyValues: false });
    },
    ...shownInForm,
  });
  const problem = useFormProblem(changeEmail.error);
  const { isDirty } = form.formState;
  const isAsked = changeEmail.isSuccess && !isDirty;

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <div className="flex flex-wrap items-center gap-x-3">
          <SettingsCardTitle>{t("email")}</SettingsCardTitle>
          <StatusDot
            tone={user.emailVerified ? "success" : "warning"}
            className="text-muted-foreground"
          >
            {user.emailVerified ? t("verified") : t("unverified")}
          </StatusDot>
        </div>
        <SettingsCardDescription>
          {t("account.email.signInWith")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent>
        <form
          method="post"
          id="user-edit-email-form"
          noValidate
          className="flex max-w-md flex-col items-start gap-3"
          onSubmit={onPromise(
            form.handleSubmit(({ email }) => {
              if (!isDirty) return;
              changeEmail.mutate({
                newEmail: email,
                // The links open on any device: they keep this language.
                callbackURL: `/${i18n.language}${EMAIL_CHANGE_PAGE}`,
              });
            }),
          )}
        >
          <Controller
            name="email"
            control={form.control}
            render={({ field, fieldState }) => {
              const error = fieldState.invalid
                ? t("account.email.change.invalid")
                : problem?.message;
              return (
                <Field data-invalid={!!error} className="w-full">
                  {/* The section's title already says it. */}
                  <FieldLabel htmlFor="user-edit-email" className="sr-only">
                    {t("email")}
                  </FieldLabel>
                  <Input
                    {...field}
                    onChange={(event) => {
                      if (!changeEmail.isIdle) changeEmail.reset();
                      field.onChange(event);
                    }}
                    id="user-edit-email"
                    type="email"
                    inputMode="email"
                    // An address reads left to right on an Arabic page too.
                    dir="ltr"
                    spellCheck={false}
                    required
                    className="rtl:text-right"
                    readOnly={changeEmail.isPending}
                    autoComplete="email"
                    aria-invalid={!!error}
                    aria-describedby={HINT_ID}
                  />
                  {error ? (
                    <FieldError id={HINT_ID}>{error}</FieldError>
                  ) : isAsked || isDirty ? (
                    <FieldDescription id={HINT_ID} role="status">
                      {/* A confirmed address has to agree first. */}
                      {user.emailVerified
                        ? isAsked
                          ? t("account.email.change.success")
                          : t("account.email.change.info")
                        : isAsked
                          ? t("account.email.change.successOne")
                          : t("account.email.change.infoOne")}
                    </FieldDescription>
                  ) : null}
                </Field>
              );
            }}
          />
          {isDirty ? (
            <Button
              type="submit"
              variant="outline"
              disabled={changeEmail.isPending}
            >
              {changeEmail.isPending ? <Spinner /> : null}
              {t("account.email.change.cta")}
            </Button>
          ) : null}
          {!user.emailVerified && !isDirty ? (
            <Button
              type="button"
              variant="outline"
              disabled={sendVerification.isPending}
              onClick={() =>
                sendVerification.mutate({
                  email: user.email,
                  callbackURL: pathsConfig.dashboard.user.settings.index,
                })
              }
            >
              {sendVerification.isPending ? <Spinner /> : null}
              {sendVerification.isPending
                ? t("account.email.confirm.loading")
                : t("account.email.confirm.cta")}
            </Button>
          ) : null}
        </form>
      </SettingsCardContent>
    </SettingsCard>
  );
};
