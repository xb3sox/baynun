"use client";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";

/** Says when a change on an agent page reaches customers. */
export function AppliesTag({ when }: { when: "saved" | "published" }) {
  const { t } = useTranslation("common");
  return (
    <Badge variant="secondary">
      {when === "saved" ? t("ui.liveWhenSaved") : t("ui.needsPublishing")}
    </Badge>
  );
}
