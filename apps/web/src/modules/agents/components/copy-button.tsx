"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { useCopyFeedback } from "~/modules/common/records/use-copy-feedback";

/**
 * Copies a block of code. `CopyRow` is for one value on one line. The result
 * shows in the button and is read out; `label` starts with the visible words.
 */
export function CopyButton({
  text,
  label,
  variant = "outline",
  size = "sm",
}: {
  text: string;
  label: string;
  /** Filled where it is the next thing to do. */
  variant?: "default" | "outline";
  size?: "default" | "sm";
}) {
  const { t } = useTranslation("dashboard");
  const { state, copy } = useCopyFeedback();

  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        type="button"
        variant={variant}
        size={size}
        aria-label={label}
        disabled={!text}
        onClick={() => void copy(text)}
      >
        {state === "copied" ? (
          <Icons.Check aria-hidden />
        ) : (
          <Icons.Copy aria-hidden />
        )}
        {state === "copied"
          ? t("agents.deploy.copied")
          : t("agents.deploy.copy")}
      </Button>
      <span role="status" className="sr-only">
        {state === "copied" && t("agents.deploy.copied")}
      </span>
      {state === "failed" && (
        <p role="alert" className="text-destructive text-sm">
          {t("agents.deploy.copyFailed")}
        </p>
      )}
    </div>
  );
}
