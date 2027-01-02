"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";

import { CALM_FIELD, CALM_INPUT } from "./parts";

const MAX_LENGTH = 254;

interface EmailFieldProps extends Omit<
  React.ComponentProps<typeof Input>,
  "type" | "id" | "value"
> {
  readonly id: string;
  readonly value: string;
  readonly isInvalid: boolean;
  /** The id of a message elsewhere in the form that is about this field too. */
  readonly refusedBy?: string;
  /** The email an invitation was sent to: shown, not changed. */
  readonly isInvited?: boolean;
}

/** The email field of every form before sign-in, with its own error. */
export const EmailField = ({
  id,
  value,
  isInvalid,
  refusedBy,
  isInvited = false,
  ...props
}: EmailFieldProps) => {
  const { t } = useTranslation(["common", "auth"]);
  const hintId = isInvited ? `${id}-hint` : undefined;
  const hasError = isInvalid || Boolean(refusedBy);

  return (
    <Field data-invalid={hasError} className={CALM_FIELD}>
      <FieldLabel htmlFor={id}>{t("common:email")}</FieldLabel>
      <Input
        autoComplete="email"
        readOnly={isInvited}
        {...props}
        id={id}
        value={value}
        type="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={MAX_LENGTH}
        required
        aria-invalid={hasError}
        className={cn(
          CALM_INPUT,
          isInvited && "bg-secondary text-muted-foreground cursor-default",
        )}
        aria-describedby={isInvalid ? `${id}-error` : (refusedBy ?? hintId)}
      />
      {isInvited && !isInvalid && (
        <FieldDescription id={hintId}>
          {t("auth:register.invitedEmail")}
        </FieldDescription>
      )}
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
