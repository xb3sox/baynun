import { Suspense } from "react";

import { TableSkeleton } from "@workspace/ui-web/table-skeleton";

import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { DemoView } from "~/modules/admin/demo/demo-view";
import { SalesSheet } from "~/modules/admin/demo/sales-sheet";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

export const generateMetadata = getMetadata({
  title: "admin:demo.header.title",
  description: "admin:demo.header.description",
});

/** Same cap as the API's DEMO_SALES_BATCH_MAX. */
const SALES_BATCH_MAX = 20;

/** Sales mode (issue #580): demo agents for a list of stores, with links. */
export default async function DemoAgentsPage() {
  const { t } = await getTranslation({ ns: ["common", "admin"] });

  return (
    <>
      <PageHeader
        className="w-full"
        title={t("admin:demo.header.title")}
        description={t("admin:demo.header.description")}
        actions={<SalesSheet max={SALES_BATCH_MAX} />}
      />
      <Suspense
        fallback={
          <TableSkeleton
            className="w-full rounded-xl"
            rows={6}
            columns={5}
            label={t("common:loading")}
          />
        }
      >
        <DemoView />
      </Suspense>
    </>
  );
}
