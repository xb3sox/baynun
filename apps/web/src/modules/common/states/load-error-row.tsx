"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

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
      className="bg-card flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Icons.TriangleAlert
          aria-hidden
          className="text-destructive mt-0.5 size-4 shrink-0"
        />
        <div className="min-w-0">
          <p className="font-medium">{title}</p>
          <p className="text-muted-foreground">{fix ?? t("loadError.fix")}</p>
        </div>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  );
}
