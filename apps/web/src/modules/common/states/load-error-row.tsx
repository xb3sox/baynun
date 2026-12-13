"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";

/**
 * A section that did not load (#128): what failed, what to do, and a retry.
 * `fix` defaults to the shared "check your connection, then try again".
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
  onRetry: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div
      role="alert"
      className="border-destructive/30 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-destructive text-sm">{title}</p>
        <p className="text-muted-foreground text-sm">
          {fix ?? t("loadError.fix")}
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  );
}
