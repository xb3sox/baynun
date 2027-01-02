"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { StatusDot } from "@workspace/ui-web/status-dot";

import type { StatusDotTone } from "@workspace/ui-web/status-dot";

const STATUSES = ["draft", "active", "paused", "archived"] as const;

function isAgentStatus(status: string): status is (typeof STATUSES)[number] {
  return (STATUSES as readonly string[]).includes(status);
}

const BADGES = {
  draft: "secondary",
  active: "success",
  paused: "warning",
  archived: "secondary",
} as const;

const TONES: Record<(typeof STATUSES)[number], StatusDotTone> = {
  draft: "neutral",
  active: "success",
  paused: "warning",
  archived: "neutral",
};

/** In the agent's own header. A row of a list has `AgentStatusDot`. */
export function AgentStatus({ status }: { status: string }) {
  const { t } = useTranslation("dashboard");

  return (
    <Badge variant={isAgentStatus(status) ? BADGES[status] : "secondary"}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {isAgentStatus(status) ? t(`agents.agentStatus.${status}`) : status}
    </Badge>
  );
}

/** The same word in a list: a dot, so a column of them stays calm. */
export function AgentStatusDot({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  const { t } = useTranslation("dashboard");
  const isKnown = isAgentStatus(status);

  return (
    <StatusDot
      tone={isKnown ? TONES[status] : "neutral"}
      className={cn(
        // Not started yet: a ring, so it differs from what was put away.
        status === "draft" &&
          "[&>span:first-child]:border-muted-foreground [&>span:first-child]:border-[1.5px] [&>span:first-child]:bg-transparent",
        className,
      )}
    >
      {isKnown ? t(`agents.agentStatus.${status}`) : status}
    </StatusDot>
  );
}
