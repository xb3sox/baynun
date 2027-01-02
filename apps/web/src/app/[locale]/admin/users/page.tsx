import {
  createSearchParamsCache,
  parseAsInteger,
  parseAsString,
  parseAsArrayOf,
  parseAsBoolean,
  parseAsStringEnum,
} from "nuqs/server";
import { Suspense } from "react";

import { getUsersResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { UserRole } from "@workspace/auth";
import { pickBy } from "@workspace/shared/utils";
import { TableSkeleton } from "@workspace/ui-web/table-skeleton";

import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { UsersDataTable } from "~/modules/admin/users/data-table/users-data-table";
import { getSortingStateParser } from "~/modules/common/hooks/use-data-table/common";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

const searchParamsCache = createSearchParamsCache({
  page: parseAsInteger.withDefault(1),
  perPage: parseAsInteger.withDefault(10),
  sort: getSortingStateParser().withDefault([{ id: "name", desc: false }]),
  q: parseAsString,
  role: parseAsArrayOf(parseAsStringEnum<UserRole>(Object.values(UserRole))),
  twoFactorEnabled: parseAsArrayOf(parseAsBoolean),
  banned: parseAsArrayOf(parseAsBoolean),
  createdAt: parseAsArrayOf(parseAsInteger),
});

export const generateMetadata = getMetadata({
  title: "admin:users.header.title",
  description: "admin:users.header.description",
});

export default async function UsersPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const searchParams = await props.searchParams;
  const { page, perPage, sort, ...rest } =
    searchParamsCache.parse(searchParams);

  const filters = pickBy(rest, Boolean);

  const promise = handle(api.admin.users.$get, {
    schema: getUsersResponseSchema,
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
        title={t("admin:users.header.title")}
        description={t("admin:users.header.description")}
      />
      <Suspense
        fallback={
          <div className="bg-card w-full overflow-hidden rounded-xl border">
            <TableSkeleton rows={8} columns={6} label={t("common:loading")} />
          </div>
        }
      >
        <UsersDataTable promise={promise} perPage={perPage} />
      </Suspense>
    </>
  );
}
