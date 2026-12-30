"use client";

import { useTranslation } from "@workspace/i18n";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";

const MAX_LENGTH = 254;

interface EmailFieldProps extends Omit<
  React.ComponentProps<typeof Input>,
  "type" | "id" | "value"
> {
  readonly id: string;
  readonly value: string;
  readonly isInvalid: boolean;
}

/** The email field of every form before sign-in, with its own error. */
export const EmailField = ({
  id,
  value,
  isInvalid,
  ...props
}: EmailFieldProps) => {
  const { t } = useTranslation(["common", "auth"]);

  return (
    <Field data-invalid={isInvalid}>
      <FieldLabel htmlFor={id}>{t("common:email")}</FieldLabel>
      <Input
        autoComplete="email"
        {...props}
        id={id}
        value={value}
        type="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={MAX_LENGTH}
        required
        aria-invalid={isInvalid}
        aria-describedby={isInvalid ? `${id}-error` : undefined}
      />
      {isInvalid && (
        <FieldError id={`${id}-error`}>
          {value
            ? t("auth:register.emailInvalid")
            : t("auth:register.emailMissing")}
        </FieldError>
      )}
    </Field>
  );
};
