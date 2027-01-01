import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink } from "~/modules/common/turbo-link";

import { creditsAlert } from "../lib/needs-you";

import type { T } from "./overview-parts";

/** One line above the numbers, only when the month's AI credits run out. */
export function CreditsAlert({
  t,
  quota,
  href,
  locale,
}: {
  t: T;
  quota: { used: number; limit: number };
  href: string;
  locale: string;
}) {
  const alert = creditsAlert(quota, locale);
  if (!alert) return null;
  const isUsed = alert.level === "used";
  return (
    <div
      data-slot="credits-alert"
      data-level={alert.level}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-2 text-sm md:px-5",
        isUsed
          ? "border-destructive/25 bg-destructive/5"
          : "border-warning/30 bg-warning/8",
      )}
    >
      <Icons.TriangleAlert
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          isUsed ? "text-destructive" : "text-warning",
        )}
      />
      <p className="min-w-0 flex-1">
        {alert.level === "used"
          ? t("home.credits.used")
          : t("home.credits.high", { percent: alert.percent })}
      </p>
      <TurboLink
        href={href}
        className="focus-visible:outline-ring flex min-h-9 items-center rounded-md font-medium underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:min-h-11"
      >
        {t("home.credits.cta")}
      </TurboLink>
    </div>
  );
}
