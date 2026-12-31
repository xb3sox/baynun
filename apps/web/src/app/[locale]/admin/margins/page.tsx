import { Suspense } from "react";

import { TableSkeleton } from "@workspace/ui-web/table-skeleton";

import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { MarginsView } from "~/modules/admin/margins/margins-view";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

export const generateMetadata = getMetadata({
  title: "admin:margins.header.title",
  description: "admin:margins.header.description",
});

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export default async function MarginsPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ t }, { month }] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    props.searchParams,
  ]);

  return (
    <>
      <PageHeader
        title={t("admin:margins.header.title")}
        description={t("admin:margins.header.description")}
      />
      <Suspense
        fallback={
          <TableSkeleton
            className="w-full rounded-xl"
            rows={6}
            columns={6}
            label={t("common:loading")}
          />
        }
      >
        <MarginsView
          month={typeof month === "string" && MONTH.test(month) ? month : null}
        />
      </Suspense>
    </>
  );
}
