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
  const { t } = await getTranslation({ ns: "common" });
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

  const sections = [
    {
      label: t("members"),
      component: <MembersDataTable organizationId={id} />,
    },
    {
      label: t("invitations"),
      component: <InvitationsDataTable organizationId={id} />,
    },
    {
      label: t("subscriptions"),
      component: <SubscriptionsDataTable organizationId={id} />,
    },
    {
      label: t("orders"),
      component: <OrdersDataTable organizationId={id} />,
    },
  ];

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <OrganizationHeader id={id} />
      <OrganizationDetails id={id} />
      <FoundingSeat id={id} />
      <div className="mt-4 flex w-full flex-col gap-10">
        <div className="flex flex-wrap gap-2">
          {sections.map(({ label }, index) => (
            <a
              className="bg-muted inline-flex min-h-11 items-center rounded-lg px-3 text-sm hover:underline"
              key={label}
              href={`#account-section-${index}`}
            >
              {label}
            </a>
          ))}
        </div>
        {sections.map(({ label, component }, index) => (
          <section
            key={label}
            id={`account-section-${index}`}
            tabIndex={-1}
            className="target:border-primary flex w-full scroll-mt-24 flex-col gap-4 target:border-s-2 target:ps-4"
          >
            <header>
              <h3 className="text-xl font-semibold tracking-tight">{label}</h3>
            </header>
            {component}
          </section>
        ))}
      </div>
    </HydrationBoundary>
  );
}
