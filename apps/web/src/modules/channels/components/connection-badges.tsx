"use client";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { connectionState } from "../lib/channel-status";
import { modeKey, statusKey } from "../lib/state";
import { STATE_TONES } from "./channel-page";

export function ModeBadge({ sandbox }: { sandbox: boolean }) {
  const { t } = useTranslation("dashboard");
  const mode = modeKey(sandbox);
  return mode === "sandbox" ? (
    <Badge
      variant="outline"
      className="border-warning bg-warning/15 text-foreground"
    >
      {t("channels.mode.sandbox")}
    </Badge>
  ) : (
    <Badge variant="secondary">{t("channels.mode.live")}</Badge>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation("dashboard");
  const key = statusKey(status);
  return (
    <StatusDot tone={STATE_TONES[connectionState(key)]}>
      {t(`channels.status.${key}`)}
    </StatusDot>
  );
}
