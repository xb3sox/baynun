"use client";

import { useTranslation } from "@workspace/i18n";
import { StatusDot } from "@workspace/ui-web/status-dot";

/**
 * Says when a change on an agent page reaches customers. Grey explains how the
 * section works; amber means a change is there now and still has to be
 * published.
 */
export function AppliesTag({
  when,
  isWaiting = false,
}: {
  when: "saved" | "published";
  /** Something in this section differs from what customers get. */
  isWaiting?: boolean;
}) {
  const { t } = useTranslation("common");
  if (when === "published" && isWaiting) {
    return <StatusDot tone="warning">{t("ui.needsPublishing")}</StatusDot>;
  }
  return (
    <StatusDot tone="neutral" className="text-muted-foreground">
      {t(when === "saved" ? "ui.liveWhenSaved" : "ui.liveWhenPublished")}
    </StatusDot>
  );
}
