"use client";

import { useEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@workspace/ui-web/input-otp";
import { Spinner } from "@workspace/ui-web/spinner";

const CODE_LENGTH = 6;

/**
 * A field with a problem: its border and its message are red, its label and
 * what was typed stay easy to read, and only the focused field stands out.
 */
export const CALM_FIELD = "data-[invalid=true]:text-foreground";
export const CALM_INPUT =
  "aria-invalid:ring-0 dark:aria-invalid:border-destructive";

/** Why the server refused, right above the button. */
export const FormError = ({ message }: { readonly message?: string }) =>
  message ? (
    <p role="alert" className="text-destructive text-sm">
      {message}
    </p>
  ) : null;

interface SubmitButtonProps {
  readonly isSubmitting: boolean;
  readonly disabled?: boolean;
  readonly children: React.ReactNode;
}

/** The form's one filled button. */
export const SubmitButton = ({
  isSubmitting,
  disabled = false,
  children,
}: SubmitButtonProps) => {
  const ref = useRef<HTMLButtonElement>(null);
  const wasSubmitting = useRef(false);

  // The form is disabled while it sends, which drops keyboard focus to the
  // page. Give it back when the form is still here, unless it moved on.
  useEffect(() => {
    if (
      wasSubmitting.current &&
      !isSubmitting &&
      document.activeElement === document.body
    ) {
      ref.current?.focus();
    }
    wasSubmitting.current = isSubmitting;
  }, [isSubmitting]);

  return (
    <Button
      ref={ref}
      type="submit"
      className="w-full"
      disabled={isSubmitting || disabled}
    >
      {isSubmitting ? <Spinner /> : null}
      {children}
    </Button>
  );
};

/** Six digits, as wide as the card, always left to right. */
export const CodeInput = (
  props: Omit<
    React.ComponentProps<typeof InputOTP>,
    "maxLength" | "render" | "children" | "containerClassName"
  >,
) => (
  <InputOTP
    maxLength={CODE_LENGTH}
    autoFocus
    autoComplete="one-time-code"
    containerClassName="max-w-none"
    {...props}
  >
    <InputOTPGroup>
      {Array.from({ length: CODE_LENGTH }, (_, index) => (
        <InputOTPSlot key={index} index={index} />
      ))}
    </InputOTPGroup>
  </InputOTP>
);

interface LastUsedBadgeProps {
  /** On the top corner of a control that has no room inside. */
  readonly isCorner?: boolean;
}

export const LastUsedBadge = ({ isCorner = false }: LastUsedBadgeProps) => {
  const { t } = useTranslation("common");
  return (
    <Badge
      variant="secondary"
      className={cn(
        isCorner &&
          "border-border bg-card absolute end-1 top-0 z-10 -translate-y-1/2",
      )}
    >
      {t("lastUsed")}
    </Badge>
  );
};
