"use client";

import { useSearchParams } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";

/**
 * How a connect came back without finishing (`?<flag>=cancelled|failed`,
 * #1079), or null. The card's connect button then reads "Try again".
 */
export function useConnectReturn(flag: string) {
  const value = useSearchParams().get(flag);
  return value === "cancelled" || value === "failed" ? value : null;
}

/** Says so on the card the connect started from. */
export function ConnectReturnNotice({
  outcome,
}: {
  outcome: "cancelled" | "failed" | null;
}) {
  const { t } = useTranslation("dashboard");
  if (!outcome) return null;
  return (
    <Alert>
      <AlertDescription>{t(`connectReturn.${outcome}`)}</AlertDescription>
    </Alert>
  );
}
