"use client";

import { useTranslation } from "@workspace/i18n";
import { StatusDot } from "@workspace/ui-web/status-dot";

/**
 * Says when a change on an agent page reaches customers. Amber means a person
 * still has to publish; the rest goes live on its own.
 */
export function AppliesTag({ when }: { when: "saved" | "published" }) {
  const { t } = useTranslation("common");
  return when === "saved" ? (
    <StatusDot tone="neutral" className="text-muted-foreground">
      {t("ui.liveWhenSaved")}
    </StatusDot>
  ) : (
    <StatusDot tone="warning">{t("ui.needsPublishing")}</StatusDot>
  );
}
