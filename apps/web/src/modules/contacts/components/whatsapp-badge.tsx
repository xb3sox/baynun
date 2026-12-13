import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";

import type { WhatsAppConsent } from "../lib/state";

const VARIANT = {
  opted_out: "destructive",
  opted_in: "success",
  unknown: "outline",
  none: "ghost",
} as const;

/** WhatsApp opt-in status of a contact, with the reason as a hint. */
export function WhatsAppBadge({ status }: { status: WhatsAppConsent }) {
  const { t } = useTranslation("dashboard");
  return (
    <Badge
      variant={VARIANT[status]}
      title={t(`contacts.whatsappHint.${status}`)}
    >
      {t(`contacts.whatsappStatus.${status}`)}
    </Badge>
  );
}
