"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { formatPhone } from "./format";
import { useCopyFeedback } from "./use-copy-feedback";

/**
 * A phone number or email in a fixed left-to-right run (it must not be
 * reordered inside Arabic text) with a copy button and a polite live region.
 * A phone number shows in groups, is copied as stored, and a tap calls it.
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
  const isPhone = /^\+\d+$/.test(value);

  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <bdi
        dir="ltr"
        className={cn("min-w-0", isPhone ? "whitespace-nowrap" : "break-all")}
      >
        {isPhone ? (
          <a
            href={`tel:${value}`}
            className="focus-visible:outline-ring rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:inline-block max-md:py-2.5"
          >
            {formatPhone(value)}
          </a>
        ) : (
          value
        )}
      </bdi>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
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
