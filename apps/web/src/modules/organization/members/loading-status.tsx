"use client";

import { useTranslation } from "@workspace/i18n";

/** Says that a list is loading, around the shape that stands in for it. */
export function LoadingStatus({
  children,
}: {
  readonly children: React.ReactNode;
}) {
  const { t } = useTranslation("common");
  return (
    <div role="status" className="flex w-full min-w-0 flex-col gap-4">
      <span className="sr-only">{t("loading")}</span>
      {children}
    </div>
  );
}
