"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { CopyRow } from "./copy-row";

/** A key or signing secret right after it was made, the only time it shows. */
export function SecretOnce({
  label,
  value,
  className,
}: {
  readonly label: string;
  readonly value: string;
  readonly className?: string;
}) {
  const { t } = useTranslation("common");
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <p className="text-sm font-medium">{label}</p>
      <CopyRow label={label} value={value} />
      <p className="text-warning flex items-start gap-2 text-sm">
        <Icons.TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t("ui.secretOnce")}
      </p>
    </div>
  );
}
