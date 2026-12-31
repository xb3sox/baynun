import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound } from "next/navigation";

import { getOrganizationResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";

import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { admin } from "~/modules/admin/lib/api";
import { OrganizationDetails } from "~/modules/admin/organizations/organization/details";
import { FoundingSeat } from "~/modules/admin/organizations/organization/founding-seat";
import { OrganizationHeader } from "~/modules/admin/organizations/organization/header";
import { InvitationsDataTable } from "~/modules/admin/organizations/organization/invitations/data-table/invitations-data-table";
import { MembersDataTable } from "~/modules/admin/organizations/organization/members/data-table/members-data-table";
import { OrdersDataTable } from "~/modules/admin/organizations/organization/orders/data-table/orders-data-table";
import { SubscriptionsDataTable } from "~/modules/admin/organizations/organization/subscriptions/data-table/subscriptions-data-table";
import { RecordLayout, RecordTabs } from "~/modules/admin/users/table/record";

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ id: string; locale: string }>;
}) => {
  const { id } = await params;
  const organization = await handle(api.admin.organizations[":id"].$get, {
    schema: getOrganizationResponseSchema,
  })({
    param: { id },
  });

  if (!organization) {
    return notFound();
  }

  return getMetadata({
    title: organization.name,
  })({ params });
};

export default async function OrganizationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { t } = await getTranslation({ ns: ["common", "admin"] });
  const { id } = await params;

  const organization = await handle(api.admin.organizations[":id"].$get, {
    schema: getOrganizationResponseSchema,
  })({
    param: { id },
  });

  if (!organization) {
    return notFound();
  }

  const queryClient = getQueryClient();
  queryClient.setQueryData(
    admin.queries.organizations.get({ id }).queryKey,
    organization,
  );

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <OrganizationHeader id={id} />
      <RecordLayout
        aside={
          <>
            <OrganizationDetails id={id} />
            <FoundingSeat id={id} />
          </>
        }
      >
        <RecordTabs
          label={t("admin:organizations.organization.tabs.label")}
          tabs={[
            {
              id: "members",
              label: t("common:members"),
              content: <MembersDataTable organizationId={id} />,
            },
            {
              id: "invitations",
              label: t("common:invitations"),
              content: <InvitationsDataTable organizationId={id} />,
            },
            {
              id: "billing",
              label: t("admin:users.user.tabs.billing"),
              content: (
                <>
                  <SubscriptionsDataTable organizationId={id} />
                  <OrdersDataTable organizationId={id} />
                </>
              ),
            },
          ]}
        />
      </RecordLayout>
    </HydrationBoundary>
  );
}
