"use client";

import { useTranslation } from "@workspace/i18n";
import { RetryButton } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

/**
 * A section that did not load (#128): what failed, what to do, and a retry.
 * No box of its own inside a card. `fix` defaults to the shared "check your connection, then try again".
 */
export function LoadErrorRow({
  title,
  fix,
  retryLabel,
  onRetry,
}: {
  title: string;
  fix?: string;
  retryLabel: string;
  onRetry: () => unknown;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div
      role="alert"
      className="bg-card flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm in-data-[slot=card]:border-0 in-data-[slot=card]:p-0"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Icons.TriangleAlert
          aria-hidden
          className="text-destructive mt-0.75 size-4 shrink-0"
        />
        <div className="min-w-0">
          <p className="font-medium text-balance">{title}</p>
          <p className="text-muted-foreground text-pretty">
            {fix ?? t("loadError.fix")}
          </p>
        </div>
      </div>
      <RetryButton
        label={retryLabel}
        onRetry={onRetry}
        className="max-sm:w-full"
      />
    </div>
  );
}
