"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { chatHeight, COLUMN, MIDDLE } from "./hosted-layout";

/** The page's shape while the agent loads: bar, greeting, message box. */
export function HostedChatSkeleton({
  embedded = false,
}: {
  embedded?: boolean;
}) {
  return (
    <div
      data-slot="hosted-chat-skeleton"
      className={cn("bg-card flex w-full flex-col", chatHeight(embedded))}
    >
      <div className="shrink-0 border-be">
        <div className={cn(COLUMN, "flex h-14 items-center gap-3")}>
          <Skeleton className="size-8 rounded-lg" />
          <Skeleton className="h-4 w-40" />
        </div>
      </div>
      <div
        className={cn(
          COLUMN,
          "flex min-h-0 flex-1 flex-col justify-end overflow-hidden",
          MIDDLE,
        )}
      >
        <div className="flex flex-col gap-4 pb-5">
          <Skeleton className="h-8 w-44" />
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-9 w-40 rounded-full pointer-coarse:h-11" />
            <Skeleton className="h-9 w-48 rounded-full pointer-coarse:h-11" />
            <Skeleton className="h-9 w-56 rounded-full pointer-coarse:h-11" />
          </div>
        </div>
        <Skeleton className="mt-1 mb-11 h-13 w-full shrink-0 rounded-xl" />
      </div>
    </div>
  );
}

/**
 * The link leads to no chat. This page is the business's, so it does not
 * send its customer to Baynun.
 */
export function HostedChatNotFound({
  embedded = false,
}: {
  embedded?: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const Title = embedded ? "h2" : "h1";
  return (
    <div
      className={cn(
        "flex w-full flex-col items-center justify-center gap-1.5 px-4 pb-16 text-center",
        chatHeight(embedded),
      )}
    >
      <Icons.MessageCircle
        aria-hidden
        className="text-muted-foreground mb-2 size-6"
      />
      <Title className="text-xl font-semibold text-balance">
        {t("agents.hostedNotFoundTitle")}
      </Title>
      <p className="text-muted-foreground max-w-sm text-sm text-pretty">
        {t("agents.hostedNotFoundDescription")}
      </p>
    </div>
  );
}
