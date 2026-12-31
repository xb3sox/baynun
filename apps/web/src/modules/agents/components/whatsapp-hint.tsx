"use client";

import { Flag, isFlagEnabled } from "@workspace/flags";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";

import { claims } from "~/config/claims";
import { TurboLink } from "~/modules/common/turbo-link";

/**
 * "Prefer WhatsApp?" after going live. Hidden while the channels page would
 * only answer "coming soon" (#849, #1132), or the Deploy page calls WhatsApp
 * coming soon (#1252).
 */
export function WhatsAppHint({ channelsHref }: { channelsHref: string }) {
  const { t } = useTranslation("dashboard");
  if (!isFlagEnabled(Flag.WHATSAPP_CONNECT) || !claims.whatsappLive) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-muted-foreground text-sm">
        {t("agents.create.live.whatsappBody")}
      </p>
      <Button
        size="sm"
        variant="outline"
        nativeButton={false}
        render={<TurboLink href={channelsHref} />}
      >
        {t("agents.create.live.whatsappAction")}
      </Button>
    </div>
  );
}
