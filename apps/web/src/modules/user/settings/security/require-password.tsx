"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";

import { passwordSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { PasswordInput } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";

import { useFormProblem } from "~/modules/auth/lib/form-problem";
import { isWrongPassword } from "~/modules/user/lib/problem";
import { onPromise } from "~/utils";

import type { PasswordPayload } from "@workspace/auth";

const ERROR_ID = "require-password-error";

interface RequirePasswordProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title?: string;
  readonly description?: string;
  readonly cta?: string;
  /** Turning a protection off reads as a warning. */
  readonly isDestructive?: boolean;
  /** Rejects when the server says no: the dialog stays and shows why. */
  readonly onConfirm: (data: PasswordPayload) => Promise<void>;
}

/** Asks for the password before a change to how the person signs in. */
export const RequirePassword = ({
  open,
  onOpenChange,
  title,
  description,
  cta,
  isDestructive = false,
  onConfirm,
}: RequirePasswordProps) => {
  const { t } = useTranslation(["common", "auth"]);
  const [error, setError] = useState<unknown>(null);
  const problem = useFormProblem(error);
  const form = useForm({
    resolver: standardSchemaResolver(passwordSchema),
    defaultValues: { password: "" },
  });
  const { isSubmitting } = form.formState;

  const handleOpenChange = (next: boolean) => {
    if (isSubmitting && !next) return;
    // Nobody finds a typed password or an old error on the next visit.
    form.reset();
    setError(null);
    onOpenChange(next);
  };

  const handleSubmit = async (data: PasswordPayload) => {
    setError(null);
    try {
      await onConfirm(data);
      form.reset();
    } catch (reason) {
      setError(reason);
      setTimeout(() => form.setFocus("password", { shouldSelect: true }), 0);
    }
  };

  const message = isWrongPassword(error)
    ? t("account.password.wrong")
    : problem?.message;

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {title ?? t("account.password.require.title")}
          </ModalTitle>
          <ModalDescription>
            {description ?? t("account.password.require.description")}
          </ModalDescription>
        </ModalHeader>

        <ModalBody>
          <form
            method="post"
            id="require-password-form"
            noValidate
            onSubmit={onPromise(form.handleSubmit(handleSubmit))}
          >
            <Controller
              name="password"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid || !!message}>
                  <FieldLabel htmlFor="require-password-password">
                    {t("password")}
                  </FieldLabel>
                  <PasswordInput
                    {...field}
                    onChange={(event) => {
                      setError(null);
                      field.onChange(event);
                    }}
                    id="require-password-password"
                    autoComplete="current-password"
                    required
                    aria-invalid={fieldState.invalid || !!message}
                    aria-describedby={ERROR_ID}
                    readOnly={isSubmitting}
                  />
                  {/* Too short to be a password here is a wrong one too. */}
                  {fieldState.invalid || message ? (
                    <FieldError id={ERROR_ID}>
                      {message ?? t("account.password.wrong")}
                    </FieldError>
                  ) : null}
                </Field>
              )}
            />
          </form>
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button type="button" variant="outline" disabled={isSubmitting}>
                {t("cancel")}
              </Button>
            }
          />
          <Button
            type="submit"
            form="require-password-form"
            variant={isDestructive ? "destructive" : "default"}
            disabled={isSubmitting}
          >
            {isSubmitting ? <Spinner /> : null}
            {cta ?? t("continue")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
