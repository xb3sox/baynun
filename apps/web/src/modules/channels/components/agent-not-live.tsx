"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

export interface AgentOption {
  id: string;
  name: string;
  /** Unset while unknown: no warning then. */
  isLive?: boolean;
}

/**
 * Warns on a channel whose agent is a draft, paused or archived: what happens
 * to its customers instead of an automatic reply (issue #1061). In a record
 * row it takes a line of its own, under the columns.
 */
export function AgentNotLive({
  agents,
  agentId,
  kind,
  className,
}: {
  agents: readonly AgentOption[];
  agentId: string;
  kind: "messages" | "website" | "calls";
  className?: string;
}) {
  const { t } = useTranslation("dashboard");
  const agent = agents.find((option) => option.id === agentId);
  if (agent?.isLive !== false) return null;
  return (
    <p
      className={cn(
        "col-span-full flex items-start gap-1.5 text-[0.8125rem]",
        className,
      )}
    >
      <Icons.TriangleAlert
        aria-hidden="true"
        className="text-warning mt-0.5 size-4 shrink-0"
      />
      {t(`channels.agentNotLive.${kind}`)}
    </p>
  );
}
