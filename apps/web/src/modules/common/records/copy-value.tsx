"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { useCopyFeedback } from "./use-copy-feedback";

/**
 * A phone number or email in a fixed left-to-right run (it must not be
 * reordered inside Arabic text) with a copy button and a polite live region.
 */
export function CopyValue({
  value,
  label,
}: {
  value: string;
  /** Names what is copied, e.g. "Phone". */
  label: string;
}) {
  const { t } = useTranslation("dashboard");
  const { state, copy } = useCopyFeedback();

  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <bdi dir="ltr" className="min-w-0 break-all">
        {value}
      </bdi>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("records.copyValue", { label })}
        onClick={() => void copy(value)}
      >
        {state === "copied" ? (
          <Icons.Check aria-hidden />
        ) : (
          <Icons.Copy aria-hidden />
        )}
      </Button>
      <span role="status" aria-live="polite" className="sr-only">
        {state === "copied" && t("records.copied", { label })}
        {state === "failed" && t("records.copyFailed")}
      </span>
    </span>
  );
}
