import { redirect } from "next/navigation";
import { Suspense } from "react";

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
import { SegmentLoading } from "~/modules/common/states/segment-loading";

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

  // The heading paints at once; the billing read streams in below it (#97).
  return (
    <>
      <SettingsHeading
        title={t("billing")}
        description={
          <>
            {t("personalBilling")}{" "}
            <bdi className="font-medium wrap-anywhere">
              {user.name || user.email}
            </bdi>
          </>
        }
      />
      <Suspense fallback={<SegmentLoading shape="settings" />}>
        <BillingSections userId={user.id} />
      </Suspense>
    </>
  );
}

async function BillingSections({ userId }: { userId: string }) {
  const summary = await handle(api.billing.summary.$get, {
    schema: getBillingSummaryResponseSchema,
  })({
    query: {
      referenceId: userId,
    },
  });

  if (
    summary.every(
      (customer) => !customer.subscriptions.length && !customer.orders.length,
    )
  ) {
    return <BillingEmpty />;
  }

  return (
    <>
      <SubscriptionsList
        referenceId={userId}
        referenceType={BillingReference.USER}
      />
      <OrdersList referenceId={userId} referenceType={BillingReference.USER} />
      <BillingInfo referenceId={userId} referenceType={BillingReference.USER} />
    </>
  );
}
