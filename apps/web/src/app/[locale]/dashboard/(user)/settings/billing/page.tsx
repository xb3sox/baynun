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
import { OrdersList } from "~/modules/billing/settings/orders/list/orders-list";
import { BillingInfo } from "~/modules/billing/settings/portal/billing-info";
import { SubscriptionsList } from "~/modules/billing/settings/subscriptions/list/subscriptions-list";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { SegmentLoading } from "~/modules/common/states/segment-loading";
import { PersonalBillingEmpty } from "~/modules/user/settings/billing/personal-billing-empty";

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
  const { t } = await getTranslation({ ns: ["common", "auth"] });
  const summary = getSummary(user.id);

  // The heading paints at once; the billing read streams in below it (#97).
  return (
    <>
      <SettingsHeading
        title={t("billing")}
        description={
          <Suspense fallback={t("auth:account.billing.empty.description")}>
            <BillingNote summary={summary} name={user.name || user.email} />
          </Suspense>
        }
      />
      <Suspense fallback={<SegmentLoading shape="settings" />}>
        <BillingSections userId={user.id} summary={summary} />
      </Suspense>
    </>
  );
}

const getSummary = (referenceId: string) =>
  handle(api.billing.summary.$get, {
    schema: getBillingSummaryResponseSchema,
  })({ query: { referenceId } });

type Summary = ReturnType<typeof getSummary>;

const isEmpty = (summary: Awaited<Summary>) =>
  summary.every(
    (customer) => !customer.subscriptions.length && !customer.orders.length,
  );

/** Whose invoices these are, or where the invoices of a business are. */
async function BillingNote({
  summary,
  name,
}: {
  summary: Summary;
  name: string;
}) {
  const { t } = await getTranslation({ ns: "auth" });
  if (isEmpty(await summary)) return t("account.billing.empty.description");
  return (
    <>
      {t("account.billing.personal")}{" "}
      <bdi className="font-medium wrap-anywhere">{name}</bdi>
    </>
  );
}

async function BillingSections({
  userId,
  summary,
}: {
  userId: string;
  summary: Summary;
}) {
  if (isEmpty(await summary)) {
    return <PersonalBillingEmpty />;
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
