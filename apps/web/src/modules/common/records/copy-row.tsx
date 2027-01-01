"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { formatPhone } from "./format";
import { useCopyFeedback } from "./use-copy-feedback";

/**
 * One value people take elsewhere: a chat link, a webhook address, a key.
 * The button says "Copied" in place, so nothing moves. A phone number reads in
 * groups and copies as it is stored.
 */
export function CopyRow({
  value,
  label,
  openHref,
  note,
  className,
}: {
  value: string;
  /** Names the value: "Chat link". */
  label: string;
  /** Adds an Open link that starts a new tab. */
  openHref?: string;
  /** Under the value: "Copy it now. It won't be shown again." */
  note?: React.ReactNode;
  className?: string;
}) {
  const { t } = useTranslation(["common", "dashboard"]);
  const { state, copy } = useCopyFeedback();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <div className="bg-muted/60 flex min-w-0 items-center gap-1 rounded-lg border p-1 ps-3">
        <bdi
          dir="ltr"
          title={value}
          className="w-0 min-w-0 flex-1 truncate text-start font-mono text-xs"
        >
          {formatPhone(value)}
        </bdi>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("dashboard:records.copyValue", { label })}
          onClick={() => void copy(value)}
        >
          {state === "copied" ? (
            <Icons.Check aria-hidden className="text-success" />
          ) : (
            <Icons.Copy aria-hidden />
          )}
          {state === "copied" ? t("common:copied") : t("common:copy")}
        </Button>
        {openHref ? (
          <a
            href={openHref}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("common:ui.openLink", { label })}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <Icons.ArrowUpRight aria-hidden className="rtl:-scale-x-100" />
            {t("common:open")}
          </a>
        ) : null}
      </div>
      {note ? <p className="text-muted-foreground text-sm">{note}</p> : null}
      <span role="status" className="sr-only">
        {state === "copied" && t("dashboard:records.copied", { label })}
      </span>
      {state === "failed" ? (
        <p role="alert" className="text-destructive text-sm">
          {t("dashboard:records.copyFailed")}
        </p>
      ) : null}
    </div>
  );
}
