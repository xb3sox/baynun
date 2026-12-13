import { useTranslation } from "@workspace/i18n";

import { StatusBadge } from "~/modules/common/records/status-badge";

import { leadStatusTone } from "../lib/state";

import type { LeadStatus } from "../lib/state";

export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  const { t } = useTranslation("dashboard");
  return (
    <StatusBadge tone={leadStatusTone(status)}>
      {t(`leads.status.${status}`)}
    </StatusBadge>
  );
}
