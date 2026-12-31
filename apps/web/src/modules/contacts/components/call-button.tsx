"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { callableNumber } from "../lib/state";

/** Calls the customer. Nothing to press when what they gave is no number. */
export function CallButton({
  phone,
  variant = "outline",
  isIconOnPhone = false,
  className,
}: {
  phone: string | null | undefined;
  variant?: "outline" | "default";
  /** Beside two other buttons a phone has no room for the word. */
  isIconOnPhone?: boolean;
  className?: string;
}) {
  const { t } = useTranslation("dashboard");
  const number = callableNumber(phone);
  if (!number) return null;
  return (
    <Button
      variant={variant}
      nativeButton={false}
      data-call={isIconOnPhone || undefined}
      className={cn(isIconOnPhone && "max-sm:size-11 max-sm:px-0", className)}
      render={
        <a href={`tel:${number}`}>
          <Icons.Phone aria-hidden />
          <span className={isIconOnPhone ? "max-sm:sr-only" : undefined}>
            {t("leads.call")}
          </span>
        </a>
      }
    />
  );
}
