import { Suspense } from "react";

import { TableSkeleton } from "@workspace/ui-web/table-skeleton";

import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { CancellationsView } from "~/modules/admin/cancellations/cancellations-view";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

export const generateMetadata = getMetadata({
  title: "admin:cancellations.header.title",
  description: "admin:cancellations.header.description",
});

export default async function CancellationsPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ t }, { reason }] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    props.searchParams,
  ]);

  return (
    <>
      <PageHeader
        title={t("admin:cancellations.header.title")}
        description={t("admin:cancellations.header.description")}
      />
      <Suspense
        fallback={
          <TableSkeleton
            className="w-full rounded-xl"
            rows={8}
            columns={5}
            label={t("common:loading")}
          />
        }
      >
        <CancellationsView
          reason={typeof reason === "string" ? reason : null}
        />
      </Suspense>
    </>
  );
}
