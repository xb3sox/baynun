"use client";

import { useSearchParams } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";

/**
 * How a connect came back without finishing (`?<flag>=cancelled|failed`,
 * #1079), or null. The connect button of its row then reads "Try again".
 */
export function useConnectReturn(flag: string) {
  const value = useSearchParams().get(flag);
  return value === "cancelled" || value === "failed" ? value : null;
}

/** Says so in the row the connect started from. */
export function ConnectReturnNotice({
  outcome,
}: {
  outcome: "cancelled" | "failed" | null;
}) {
  const { t } = useTranslation("dashboard");
  if (!outcome) return null;
  return (
    <p className="flex items-start gap-1.5 text-[0.8125rem]">
      <Icons.TriangleAlert
        aria-hidden="true"
        className="text-warning mt-0.5 size-4 shrink-0"
      />
      {t(`connectReturn.${outcome}`)}
    </p>
  );
}
