import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound } from "next/navigation";

import { getUser } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { admin } from "~/modules/admin/lib/api";
import { RecordLayout, RecordTabs } from "~/modules/admin/users/table/record";
import { AccountsList } from "~/modules/admin/users/user/accounts/accounts-list";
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
  const { t } = await getTranslation({ ns: ["common", "admin"] });
  const { id } = await params;
  const user = await getUser({ id });

  if (!user) {
    return notFound();
  }

  const queryClient = getQueryClient();
  queryClient.setQueryData(admin.queries.users.get({ id }).queryKey, user);

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <UserHeader id={id} />
      <RecordLayout aside={<UserDetails id={id} />}>
        <RecordTabs
          label={t("admin:users.user.tabs.label")}
          anchors={{ "user-sessions": "sign-in" }}
          tabs={[
            {
              id: "workspaces",
              label: t("admin:users.user.tabs.workspaces"),
              content: (
                <>
                  <MembershipsDataTable userId={id} />
                  <InvitationsDataTable userId={id} />
                </>
              ),
            },
            {
              id: "sign-in",
              label: t("admin:users.user.tabs.signIn"),
              content: (
                <>
                  <AccountsList id={id} />
                  <SessionsList id={id} />
                </>
              ),
            },
            {
              id: "billing",
              label: t("admin:users.user.tabs.billing"),
              content: (
                <>
                  <SubscriptionsDataTable userId={id} />
                  <OrdersDataTable userId={id} />
                </>
              ),
            },
          ]}
        />
      </RecordLayout>
    </HydrationBoundary>
  );
}
