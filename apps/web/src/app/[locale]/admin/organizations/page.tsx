import {
  createSearchParamsCache,
  parseAsArrayOf,
  parseAsInteger,
  parseAsString,
} from "nuqs/server";
import { Suspense } from "react";

import { getOrganizationsResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { pickBy } from "@workspace/shared/utils";
import { TableSkeleton } from "@workspace/ui-web/table-skeleton";

import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { OrganizationsDataTable } from "~/modules/admin/organizations/data-table/organizations-data-table";
import { getSortingStateParser } from "~/modules/common/hooks/use-data-table/common";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

export const generateMetadata = getMetadata({
  title: "admin:organizations.header.title",
  description: "admin:organizations.header.description",
});

const searchParamsCache = createSearchParamsCache({
  page: parseAsInteger.withDefault(1),
  perPage: parseAsInteger.withDefault(10),
  sort: getSortingStateParser().withDefault([{ id: "name", desc: false }]),
  q: parseAsString,
  createdAt: parseAsArrayOf(parseAsInteger),
  members: parseAsArrayOf(parseAsInteger),
});

export default async function OrganizationsPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const searchParams = await props.searchParams;
  const { page, perPage, sort, ...rest } =
    searchParamsCache.parse(searchParams);

  const filters = pickBy(rest, Boolean);

  const promise = handle(api.admin.organizations.$get, {
    schema: getOrganizationsResponseSchema,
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
        title={t("admin:organizations.header.title")}
        description={t("admin:organizations.header.description")}
      />
      <Suspense
        fallback={
          <div className="bg-card w-full overflow-hidden rounded-xl border">
            <TableSkeleton rows={8} columns={4} label={t("common:loading")} />
          </div>
        }
      >
        <OrganizationsDataTable promise={promise} perPage={perPage} />
      </Suspense>
    </>
  );
}
