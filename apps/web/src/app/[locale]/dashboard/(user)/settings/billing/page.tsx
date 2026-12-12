import { redirect } from "next/navigation";

import { getBillingSummaryResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { BillingReference } from "@workspace/billing";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { BillingEmpty } from "~/modules/billing/settings/billing-empty";
import { OrdersList } from "~/modules/billing/settings/orders/list/orders-list";
import { BillingInfo } from "~/modules/billing/settings/portal/billing-info";
import { SubscriptionsList } from "~/modules/billing/settings/subscriptions/list/subscriptions-list";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";

export const generateMetadata = getMetadata({
  title: "billing",
  description: "billing:manage.description",
});

export default async function BillingPage() {
  const session = await getSession();

  if (!session?.user) {
    return redirect(pathsConfig.auth.login);
  }

  const { user } = session;
  const { t } = await getTranslation({ ns: "common" });

  const summary = await handle(api.billing.summary.$get, {
    schema: getBillingSummaryResponseSchema,
  })({
    query: {
      referenceId: user.id,
    },
  });

  if (
    summary.every(
      (customer) => !customer.subscriptions.length && !customer.orders.length,
    )
  ) {
    return (
      <>
        <SettingsHeading title={t("billing")} />
        <BillingEmpty />
      </>
    );
  }

  return (
    <>
      <SettingsHeading title={t("billing")} />
      <SubscriptionsList
        referenceId={user.id}
        referenceType={BillingReference.USER}
      />
      <OrdersList referenceId={user.id} referenceType={BillingReference.USER} />
      <BillingInfo
        referenceId={user.id}
        referenceType={BillingReference.USER}
      />
    </>
  );
}
