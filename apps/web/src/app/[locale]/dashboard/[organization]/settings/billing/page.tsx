import { notFound, redirect } from "next/navigation";

import {
  getBillingSummaryResponseSchema,
  getTaxInvoicesResponseSchema,
} from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { toMemberRole } from "@workspace/auth";
import {
  BillingReference,
  PAID_CHECKOUT_ENABLED,
  config as billingConfig,
  findPlanByVariantId,
  isFoundingOfferOpen,
} from "@workspace/billing";

import { claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { authClient } from "~/lib/auth/client";
import {
  getMemberByUserId,
  getOrganization,
  getSession,
} from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { InvoicesList } from "~/modules/billing/invoices/invoices-list";
import { getPricingPlans } from "~/modules/billing/pricing/plans";
import { BillingEmpty } from "~/modules/billing/settings/billing-empty";
import { OrdersList } from "~/modules/billing/settings/orders/list/orders-list";
import { PlanPicker } from "~/modules/billing/settings/plan-picker";
import { BillingInfo } from "~/modules/billing/settings/portal/billing-info";
import { RenewalNotice } from "~/modules/billing/settings/renewal-notice";
import { SubscriptionsList } from "~/modules/billing/settings/subscriptions/list/subscriptions-list";
import { TopUpPacks } from "~/modules/billing/settings/top-up-packs";
import { UsageMeters } from "~/modules/billing/settings/usage-meters";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";

export const generateMetadata = getMetadata({
  title: "organization:billing.title",
  description: "organization:billing.description",
});

export default async function BillingPage({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const { organization } = await params;
  const activeOrganization = await getOrganization({ slug: organization });
  const { t } = await getTranslation({ ns: "organization" });
  const session = await getSession();

  if (!activeOrganization) {
    return notFound();
  }

  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: session?.user?.id ?? "",
  });
  const canRead = authClient.organization.checkRolePermission({
    permissions: {
      billing: ["read"],
    },
    role: toMemberRole(member?.role),
  });

  if (!canRead) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  const [summary, entitlements] = await Promise.all([
    handle(api.billing.summary.$get, {
      schema: getBillingSummaryResponseSchema,
    })({
      query: {
        referenceId: activeOrganization.id,
      },
    }),
    // The meters are extra: if they fail, the rest of Billing still renders.
    handle(api.billing.entitlements.$get)({
      query: {
        referenceId: activeOrganization.id,
      },
    }).catch(() => null),
  ]);
  const usageMeters = entitlements ? (
    <UsageMeters usage={entitlements.usage} limits={entitlements.limits} />
  ) : null;

  // Tax invoices: owners and admins only (billing `create`); the API checks
  // the same permission and the tenant.
  const canManage = authClient.organization.checkRolePermission({
    permissions: {
      billing: ["create"],
    },
    role: toMemberRole(member?.role),
  });
  const invoices = canManage
    ? await handle(api.billing.invoices.$get, {
        schema: getTaxInvoicesResponseSchema,
      })({
        query: {
          referenceId: activeOrganization.id,
        },
      })
    : null;
  // Owners and admins pay the renewal invoice; members only read billing.
  const renewalNotice =
    canManage && entitlements?.renewal ? (
      <RenewalNotice renewal={entitlements.renewal} />
    ) : null;
  // Top-up packs (#412): owners and admins buy them (checkout needs `create`).
  const topUpPacks =
    canManage && billingConfig.topUpPacks.length ? (
      <TopUpPacks
        packs={billingConfig.topUpPacks}
        referenceId={activeOrganization.id}
      />
    ) : null;
  // Plans with a monthly / yearly switch (#590): owners and admins choose
  // one (checkout needs `create`); sales takes it while checkout is off.
  // Beside an active paid period only higher plans are offered, through
  // sales (#95): checkout would sell a second period.
  const activePeriod = summary
    .flatMap((customer) => customer.subscriptions)
    .find((sub) => sub.status === "active");
  const currentPlanId = activePeriod
    ? findPlanByVariantId(activePeriod.variantId).plan?.id
    : undefined;
  // An active period on a plan the config no longer lists: offer nothing.
  const planPicker =
    canManage && (!activePeriod || currentPlanId) ? (
      <PlanPicker
        plans={getPricingPlans()}
        referenceId={activeOrganization.id}
        canCheckout={PAID_CHECKOUT_ENABLED && claims.paymentsLive}
        isFoundingOpen={isFoundingOfferOpen()}
        currentPlanId={currentPlanId}
      />
    ) : null;
  const invoicesList = invoices ? (
    <InvoicesList invoices={invoices} organizationSlug={organization} />
  ) : null;

  if (
    summary.every(
      (customer) => !customer.subscriptions.length && !customer.orders.length,
    )
  ) {
    return (
      <>
        <SettingsHeading
          title={t("billing.title")}
          description={t("billing.description")}
        />
        <BillingEmpty />
        {planPicker}
        {usageMeters}
        {topUpPacks}
        {invoicesList}
      </>
    );
  }

  return (
    <>
      <SettingsHeading
        title={t("billing.title")}
        description={t("billing.description")}
      />
      {renewalNotice}
      <SubscriptionsList
        referenceId={activeOrganization.id}
        referenceType={BillingReference.ORGANIZATION}
      />
      {planPicker}
      {usageMeters}
      {topUpPacks}
      <OrdersList
        referenceId={activeOrganization.id}
        referenceType={BillingReference.ORGANIZATION}
      />
      <BillingInfo
        referenceId={activeOrganization.id}
        referenceType={BillingReference.ORGANIZATION}
      />
      {invoicesList}
    </>
  );
}
