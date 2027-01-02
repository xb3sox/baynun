"use client";

import { useTranslation } from "@workspace/i18n";
import { RecordList } from "@workspace/ui-web/record-list";

import { SallaCard } from "~/modules/integrations/salla/salla-card";
import { ZidCard } from "~/modules/integrations/zid/zid-card";

export const STORE_COLUMNS = "minmax(0,1fr) auto";

/** On a phone the line under the tabs is the list's top edge, as in Team. */
export const STORES_UNDER_TABS = "max-md:-mt-4 max-md:border-t-0";

/** Settings → Integrations → Stores. Owner only, like the API. */
export function StoresPanel({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <RecordList
      columns={STORE_COLUMNS}
      className={STORES_UNDER_TABS}
      aria-label={t("integrations.tabs.stores")}
    >
      <SallaCard organizationId={organizationId} />
      <ZidCard organizationId={organizationId} />
    </RecordList>
  );
}
