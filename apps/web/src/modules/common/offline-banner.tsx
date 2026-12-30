"use client";

import { useOffline } from "next/offline";

import { useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";

import { usePublishedHeight } from "~/modules/common/use-published-height";

export function OfflineBanner() {
  const isOffline = useOffline();
  const { t } = useTranslation("common");
  // The signed-in frame moves down by this much, so nothing hides under it.
  const heightRef = usePublishedHeight("--offline-height");

  if (!isOffline) {
    return null;
  }

  return (
    <div
      ref={heightRef}
      role="status"
      className="bg-foreground text-background fixed inset-x-0 top-(--banner-height,0px) z-50 flex min-h-9 items-center justify-center gap-2 px-4 py-2 text-sm"
    >
      <Icons.TriangleAlert aria-hidden className="size-4 shrink-0" />
      {t("offline.banner")}
    </div>
  );
}
