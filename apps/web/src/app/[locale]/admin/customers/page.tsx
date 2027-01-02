import { parseAsArrayOf, parseAsInteger, parseAsString } from "nuqs/server";
import { createSearchParamsCache } from "nuqs/server";
import { Suspense } from "react";

import { getCustomersResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { pickBy } from "@workspace/shared/utils";
import { TableSkeleton } from "@workspace/ui-web/table-skeleton";

import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { CustomersDataTable } from "~/modules/admin/customers/data-table/customers-data-table";
import { getSortingStateParser } from "~/modules/common/hooks/use-data-table/common";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

export const generateMetadata = getMetadata({
  title: "admin:customers.header.title",
  description: "admin:customers.header.description",
});

const searchParamsCache = createSearchParamsCache({
  page: parseAsInteger.withDefault(1),
  perPage: parseAsInteger.withDefault(10),
  sort: getSortingStateParser().withDefault([{ id: "name", desc: false }]),
  q: parseAsString,
  createdAt: parseAsArrayOf(parseAsInteger),
  provider: parseAsArrayOf(parseAsString),
  subscriptions: parseAsArrayOf(parseAsInteger),
  orders: parseAsArrayOf(parseAsInteger),
});

export default async function CustomersPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const searchParams = await props.searchParams;
  const { page, perPage, sort, ...rest } =
    searchParamsCache.parse(searchParams);

  const filters = pickBy(rest, Boolean);

  const promise = handle(api.admin.customers.$get, {
    schema: getCustomersResponseSchema,
  })({
    query: {
      ...filters,
      page: page.toString(),
      perPage: perPage.toString(),
      sort: JSON.stringify(sort),
    },
  });

  const { t } = await getTranslation({ ns: ["common", "admin"] });

  return (
    <>
      <PageHeader
        title={t("admin:customers.header.title")}
        description={t("admin:customers.header.description")}
      />
      <Suspense
        fallback={
          <div className="bg-card w-full overflow-hidden rounded-xl border">
            <TableSkeleton rows={8} columns={5} label={t("common:loading")} />
          </div>
        }
      >
        <CustomersDataTable promise={promise} perPage={perPage} />
      </Suspense>
    </>
  );
}
