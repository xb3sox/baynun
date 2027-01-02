"use client";

import { useTranslation } from "@workspace/i18n";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { PasswordInput } from "@workspace/ui-web/input";

import { CALM_FIELD, CALM_INPUT } from "./parts";

interface NewPasswordFieldProps extends Omit<
  React.ComponentProps<typeof PasswordInput>,
  "id" | "value"
> {
  /** Starts the ids: `<id>-error`, `<id>-rule`. */
  readonly id: string;
  readonly value: string;
  readonly label: string;
  /** Missing or too short. */
  readonly isInvalid: boolean;
  /** Why the server turned this password down, e.g. a known leak. */
  readonly refusal?: string;
}

/** Choosing a password: the rule under the field, or what is wrong with it. */
export const NewPasswordField = ({
  id,
  value,
  label,
  isInvalid,
  refusal,
  ...props
}: NewPasswordFieldProps) => {
  const { t } = useTranslation("auth");
  const hasError = isInvalid || Boolean(refusal);
  const missing = value
    ? t("register.passwordLength")
    : t("register.passwordMissing");

  return (
    <Field data-invalid={hasError} className={CALM_FIELD}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <PasswordInput
        {...props}
        id={id}
        value={value}
        autoComplete="new-password"
        required
        aria-invalid={hasError}
        className={CALM_INPUT}
        aria-describedby={hasError ? `${id}-error` : `${id}-rule`}
      />
      {hasError ? (
        <FieldError id={`${id}-error`}>
          {isInvalid ? missing : refusal}
        </FieldError>
      ) : (
        <p id={`${id}-rule`} className="text-muted-foreground text-sm">
          {t("register.passwordLength")}
        </p>
      )}
    </Field>
  );
};
