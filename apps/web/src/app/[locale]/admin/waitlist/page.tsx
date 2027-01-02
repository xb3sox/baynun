import { Suspense } from "react";

import { TableSkeleton } from "@workspace/ui-web/table-skeleton";

import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { WaitlistView } from "~/modules/admin/waitlist/waitlist-view";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

export const generateMetadata = getMetadata({
  title: "admin:waitlist.header.title",
  description: "admin:waitlist.header.description",
});

export default async function WaitlistPage() {
  const { t } = await getTranslation({ ns: ["common", "admin"] });

  return (
    <Suspense
      fallback={
        <>
          <PageHeader title={t("admin:waitlist.header.title")} />
          <TableSkeleton
            className="w-full rounded-xl"
            rows={8}
            columns={6}
            label={t("common:loading")}
          />
        </>
      }
    >
      <WaitlistView />
    </Suspense>
  );
}
