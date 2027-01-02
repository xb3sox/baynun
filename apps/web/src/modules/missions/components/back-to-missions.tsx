"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink as Link } from "~/modules/common/turbo-link";

import { PHONE_TOUCH } from "./mission-layout";

export function BackToMissions({ href }: { href: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <Link
      href={href}
      className={cn(
        PHONE_TOUCH,
        "text-muted-foreground hover:text-foreground focus-visible:outline-ring inline-flex min-h-6 items-center gap-1 self-start rounded-sm text-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid",
      )}
    >
      <Icons.ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
      {t("missions.back")}
    </Link>
  );
}
