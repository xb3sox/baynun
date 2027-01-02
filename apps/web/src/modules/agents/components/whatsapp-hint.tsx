"use client";

import { Flag, isFlagEnabled } from "@workspace/flags";
import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";

import { claims } from "~/config/claims";
import { TurboLink } from "~/modules/common/turbo-link";

/**
 * WhatsApp as one more place to answer. Hidden while the channels page would
 * only answer "coming soon" (#849, #1132), or the Deploy page calls WhatsApp
 * coming soon (#1252).
 */
export function WhatsAppHint({ channelsHref }: { channelsHref: string }) {
  const { t } = useTranslation("dashboard");
  if (!isFlagEnabled(Flag.WHATSAPP_CONNECT) || !claims.whatsappLive) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="text-sm font-semibold">{t("setup.live.whatsapp")}</h2>
        <p className="text-muted-foreground text-sm">
          {t("agents.create.live.whatsappBody")}
        </p>
      </div>
      <TurboLink
        href={channelsHref}
        className={buttonVariants({ variant: "outline" })}
      >
        {t("agents.create.live.whatsappAction")}
      </TurboLink>
    </div>
  );
}
