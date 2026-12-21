import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound } from "next/navigation";

import { getUser } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { admin } from "~/modules/admin/lib/api";
import { AccountsDataTable } from "~/modules/admin/users/user/accounts/data-table/accounts-data-table";
import { UserDetails } from "~/modules/admin/users/user/details";
import { UserHeader } from "~/modules/admin/users/user/header";
import { InvitationsDataTable } from "~/modules/admin/users/user/invitations/data-table/invitations-data-table";
import { MembershipsDataTable } from "~/modules/admin/users/user/memberships/data-table/memberships-data-table";
import { OrdersDataTable } from "~/modules/admin/users/user/orders/data-table/orders-data-table";
import { SessionsList } from "~/modules/admin/users/user/sessions/sessions-list";
import { SubscriptionsDataTable } from "~/modules/admin/users/user/subscriptions/data-table/subscriptions-data-table";

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ id: string; locale: string }>;
}) => {
  const { id } = await params;
  const user = await getUser({ id });

  if (!user) {
    return notFound();
  }

  return getMetadata({
    title: user.name,
  })({ params });
};

export default async function UserPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { t } = await getTranslation({ ns: "common" });
  const { id } = await params;
  const user = await getUser({ id });

  if (!user) {
    return notFound();
  }

  const queryClient = getQueryClient();
  queryClient.setQueryData(admin.queries.users.get({ id }).queryKey, user);

  const sections = [
    {
      label: t("accounts"),
      component: <AccountsDataTable id={id} />,
    },
    {
      label: t("subscriptions"),
      component: <SubscriptionsDataTable userId={id} />,
    },
    {
      label: t("orders"),
      component: <OrdersDataTable userId={id} />,
    },
    {
      label: t("memberships"),
      component: <MembershipsDataTable userId={id} />,
    },
    {
      label: t("invitations"),
      component: <InvitationsDataTable userId={id} />,
    },
  ];

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <UserHeader id={id} />
      <UserDetails id={id} />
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
          <a
            href="#user-sessions"
            className="bg-muted inline-flex min-h-11 items-center rounded-lg px-3 text-sm hover:underline"
          >
            {t("sessions")}
          </a>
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
        <SessionsList id={id} />
      </div>
    </HydrationBoundary>
  );
}
