import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { leadStatusTone } from "../lib/state";

import type { LeadStatus } from "../lib/state";

/** Contacted and qualified are both under way: a ring, then the full dot. */
const OPEN_DOT =
  "[&>[aria-hidden]]:border-2 [&>[aria-hidden]]:border-primary [&>[aria-hidden]]:bg-transparent";

/** Where a lead stands: a dot and its word, in lists and in the sheet. */
export function LeadStatusDot({
  status,
  className,
}: {
  status: LeadStatus;
  className?: string;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <StatusDot
      tone={leadStatusTone(status)}
      className={cn(status === "contacted" && OPEN_DOT, className)}
    >
      {t(`leads.status.${status}`)}
    </StatusDot>
  );
}
