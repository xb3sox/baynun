"use client";

import { useOffline } from "next/offline";

import { useTranslation } from "@workspace/i18n";

import { usePublishedHeight } from "~/modules/common/use-published-height";

export function OfflineBanner() {
  const isOffline = useOffline();
  const { t } = useTranslation("common");
  // An open inbox conversation on a phone starts below it (#1058).
  const heightRef = usePublishedHeight("--offline-height");

  if (!isOffline) {
    return null;
  }

  return (
    <div
      ref={heightRef}
      role="status"
      className="bg-foreground text-background fixed inset-x-0 top-0 z-50 flex items-center justify-center px-4 py-2 text-center text-sm"
    >
      {t("offline.banner")}
    </div>
  );
}
