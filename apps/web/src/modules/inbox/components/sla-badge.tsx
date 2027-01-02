import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { Icons } from "@workspace/ui-web/icons";

import { formatSlaDuration, slaBadgeStyle } from "../lib/sla";

import type { ConversationSummary } from "../lib/types";

/**
 * Business time left on the conversation's running SLA target (issue #521):
 * calm while running, amber near the deadline, red once overdue, and a moon
 * while the clock is paused outside business hours. `detailed` spells out the
 * target and the policy (thread header); rows keep it to the time.
 */
export function SlaBadge({
  sla,
  detailed = false,
  isPlain = false,
}: {
  sla: ConversationSummary["sla"];
  detailed?: boolean;
  /** Icon and words without the pill, in a narrow row. */
  isPlain?: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const current = sla?.current;
  // No deadline: the calendar never opens (nothing to count down).
  if (!sla || !current || current.remainingMs === null) return null;

  const time = formatSlaDuration(current.remainingMs, i18n.language);
  const breached = current.state === "breached";
  const short = breached
    ? t("inbox.sla.overdue", { time })
    : t("inbox.sla.left", { time });
  const target = t(`inbox.sla.targets.${current.target}`);
  const description = [
    t("inbox.sla.status", { target, time: short }),
    current.state === "at_risk" ? t("inbox.sla.atRisk") : null,
    current.paused ? t("inbox.sla.paused") : null,
    t("inbox.sla.policy", { name: sla.policyName }),
  ]
    .filter(Boolean)
    .join(" · ");
  const Icon = current.paused ? Icons.Moon : Icons.ClockFading;

  return (
    <Badge
      variant={slaBadgeStyle(current.state)}
      className={cn(
        isPlain &&
          "min-h-0 shrink-0 border-0 bg-transparent p-0 dark:bg-transparent",
      )}
      title={description}
      data-sla-state={current.state}
    >
      <Icon aria-hidden className="size-3" />
      <span aria-hidden className="tabular-nums">
        {detailed ? t("inbox.sla.status", { target, time: short }) : short}
      </span>
      <span className="sr-only">{description}</span>
    </Badge>
  );
}
