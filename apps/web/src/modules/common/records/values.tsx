"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { ChannelIcon } from "~/modules/inbox/components/conversation-meta";

import type { ComponentProps } from "react";

/** A phone, email, address or code: never reordered inside Arabic text. */
export function LtrValue({ className, ...props }: ComponentProps<"bdi">) {
  return <bdi dir="ltr" className={cn("min-w-0", className)} {...props} />;
}

/** The channel's own icon and name. */
export function ChannelLabel({
  channel,
  className,
}: {
  readonly channel: ComponentProps<typeof ChannelIcon>["channel"];
  readonly className?: string;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap",
        className,
      )}
    >
      <ChannelIcon channel={channel} />
      {t(`inbox.channels.${channel}`)}
    </span>
  );
}

/** An empty cell: nothing to see, a word for screen readers. */
export function NotProvided() {
  const { t } = useTranslation("dashboard");
  return <span className="sr-only">{t("records.notProvided")}</span>;
}
