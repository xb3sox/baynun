"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import type { Handling } from "../lib/hosted-chat";

const LINE = "text-muted-foreground flex items-start gap-2 text-sm";
const LINE_ICON = "mt-0.5 size-4 shrink-0";

/** Right above the message box: who answers, and opening hours. */
export function HostedNotices({
  handling,
  closedMessage,
}: {
  handling: Handling;
  /** The business's own words, while it is closed. */
  closedMessage: string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const isWaiting = handling === "waiting";
  const isWithTeam = isWaiting || handling === "human";

  return (
    <>
      {/* Mounted before it has something to say, so it is read out. */}
      <div role="status" hidden={!isWithTeam} className={LINE}>
        <Icons.Headset aria-hidden className={LINE_ICON} />
        <span className="text-balance">
          {isWithTeam
            ? t(
                isWaiting
                  ? "agents.hostedWaitingBanner"
                  : "agents.escalatedBanner",
              )
            : null}
        </span>
      </div>
      {/* One line at a time: once asked for, a person is what to wait for. */}
      {closedMessage && !isWithTeam ? (
        <p data-slot="hosted-closed" className={LINE}>
          <Icons.Clock aria-hidden className={LINE_ICON} />
          <span
            dir="auto"
            // No room on a phone on its side; sent again as the reply.
            className="min-w-0 flex-1 text-start text-balance wrap-break-word [@media(max-height:32rem)]:line-clamp-1"
          >
            {closedMessage}
          </span>
        </p>
      ) : null}
    </>
  );
}

/** Under the message that got no answer. */
export function HostedSendError({
  isCountryBlocked,
  onRetry,
}: {
  /** Trying again cannot help. */
  isCountryBlocked: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation("dashboard");

  return (
    <div
      role="alert"
      className="border-destructive/20 bg-destructive/5 flex w-fit max-w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border py-2 ps-3 pe-2 text-sm"
    >
      <span className="text-destructive flex min-w-0 items-start gap-2">
        <Icons.TriangleAlert aria-hidden className={LINE_ICON} />
        {t(
          isCountryBlocked
            ? "agents.hostedCountryBlocked"
            : "agents.hostedSendError",
        )}
      </span>
      {isCountryBlocked ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:min-h-11"
          onClick={onRetry}
        >
          {t("agents.hostedRetry")}
        </Button>
      )}
    </div>
  );
}
