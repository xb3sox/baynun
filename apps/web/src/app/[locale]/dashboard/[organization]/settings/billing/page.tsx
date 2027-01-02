import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import {
  getBillingSummaryResponseSchema,
  getTaxInvoicesResponseSchema,
} from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { toMemberRole } from "@workspace/auth";
import {
  BillingReference,
  PAID_CHECKOUT_ENABLED,
  Currency,
  config as billingConfig,
  isFoundingOfferOpen,
} from "@workspace/billing";
import { SELECTED_BILLING_CAPABILITIES } from "@workspace/billing-web/provider";

import { claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { authClient } from "~/lib/auth/client";
import { getOrganization } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { InvoicesList } from "~/modules/billing/invoices/invoices-list";
import { getRequestCurrency } from "~/modules/billing/pricing/currency";
import { getPricingPlans } from "~/modules/billing/pricing/plans";
import { BillingEmpty } from "~/modules/billing/settings/billing-empty";
import { BillingLoading } from "~/modules/billing/settings/billing-loading";
import { OrdersList } from "~/modules/billing/settings/orders/list/orders-list";
import { PlanPicker } from "~/modules/billing/settings/plan-picker";
import { getPlanPickerState } from "~/modules/billing/settings/plan-picker-state";
import { BillingInfo } from "~/modules/billing/settings/portal/billing-info";
import { RenewalNotice } from "~/modules/billing/settings/renewal-notice";
import { SubscriptionsList } from "~/modules/billing/settings/subscriptions/list/subscriptions-list";
import { TopUpPacks } from "~/modules/billing/settings/top-up-packs";
import {
  UsageMeters,
  UsageUnavailable,
} from "~/modules/billing/settings/usage-meters";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { getSettingsAccess } from "~/modules/organization/lib/settings-access";
import { TwoFactorBlockNotice } from "~/modules/organization/settings/edit-two-factor-policy";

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
  if (!activeOrganization) {
    return notFound();
  }

  const access = await getSettingsAccess(activeOrganization.id);
  const role = toMemberRole(access.role);
  const canRead = authClient.organization.checkRolePermission({
    permissions: {
      billing: ["read"],
    },
    role,
  });

  if (!canRead) {
    return redirect(pathsConfig.dashboard.organization(organization).index);
  }

  // Tax invoices, renewal, top-ups and plans: owners and admins only
  // (billing `create`); the API checks the same permission and the tenant.
  const canManage = authClient.organization.checkRolePermission({
    permissions: {
      billing: ["create"],
    },
    role,
  });

  // Opening the billing portal and cancelling: owners only.
  const canChange = authClient.organization.checkRolePermission({
    permissions: {
      billing: ["update", "delete"],
    },
    role,
  });

  // The heading paints at once; the billing reads stream in below it (#97).
  return (
    <HydrationBoundary state={dehydrate(access.queryClient)}>
      <SettingsHeading
        title={t("billing.title")}
        description={t("billing.description")}
      />
      {access.isBlocked ? (
        <TwoFactorBlockNotice organizationId={activeOrganization.id} />
      ) : (
        <div className="flex w-full max-w-218 min-w-0 flex-col gap-6 pt-2">
          <Suspense fallback={<BillingLoading hasPlans={canManage} />}>
            <BillingSections
              organizationId={activeOrganization.id}
              organizationSlug={organization}
              canManage={canManage}
              canChange={canChange}
            />
          </Suspense>
        </div>
      )}
    </HydrationBoundary>
  );
}

async function BillingSections({
  organizationId,
  organizationSlug,
  canManage,
  canChange,
}: {
  organizationId: string;
  organizationSlug: string;
  canManage: boolean;
  canChange: boolean;
}) {
  const { t } = await getTranslation({ ns: "billing" });
  const [summary, entitlements] = await Promise.all([
    handle(api.billing.summary.$get, {
      schema: getBillingSummaryResponseSchema,
    })({
      query: {
        referenceId: organizationId,
      },
    }),
    // The meters are extra: if they fail, the rest of Billing still renders.
    handle(api.billing.entitlements.$get)({
      query: {
        referenceId: organizationId,
      },
    }).catch(() => null),
  ]);
  const usageMeters = entitlements ? (
    <UsageMeters usage={entitlements.usage} limits={entitlements.limits} />
  ) : null;

  // ZATCA tax invoices only where the provider issues none itself (Stripe
  // sends its own, #839).
  const invoices =
    canManage && SELECTED_BILLING_CAPABILITIES.taxInvoices
      ? await handle(api.billing.invoices.$get, {
          schema: getTaxInvoicesResponseSchema,
        })({
          query: {
            referenceId: organizationId,
          },
        })
      : null;
  // Owners and admins pay the renewal invoice; members only read billing.
  const renewalNotice =
    canManage && entitlements?.renewal ? (
      <RenewalNotice renewal={entitlements.renewal} />
    ) : null;
  // Top-up packs (#412): owners and admins buy them (checkout needs `create`),
  // where the provider's payments grant the credits.
  const topUpPacks =
    canManage &&
    SELECTED_BILLING_CAPABILITIES.topUps &&
    billingConfig.topUpPacks.length ? (
      <TopUpPacks
        packs={billingConfig.topUpPacks}
        referenceId={organizationId}
      />
    ) : null;
  // Plans with a monthly / yearly switch (#590): owners and admins choose
  // one (checkout needs `create`); sales takes it while checkout is off.
  // Beside a live period only higher plans, through sales; none while a
  // renewal is past due (#95). See `getPlanPickerState`.
  const plans = getPricingPlans();
  // Both currencies, SAR in Saudi Arabia and USD elsewhere first (#902).
  const pickerPlans = [
    ...plans,
    ...getPricingPlans(undefined, undefined, Currency.USD),
  ];
  const defaultCurrency = await getRequestCurrency();
  const pickerState = getPlanPickerState(
    summary.flatMap((customer) => customer.subscriptions),
    plans,
  );
  const canCheckout = PAID_CHECKOUT_ENABLED && claims.paymentsLive;
  // What checkout would charge this workspace, founding seat included
  // (#1033). If it fails, the picker shows list prices, and checkout refuses
  // to charge anything else.
  const offer =
    canManage && canCheckout && pickerState.kind === "choose"
      ? await handle(api.billing.founding.$get)({
          query: { referenceId: organizationId },
        }).catch(() => null)
      : null;
  const planPicker =
    canManage && pickerState.kind !== "hidden" ? (
      <PlanPicker
        plans={pickerPlans}
        defaultCurrency={defaultCurrency}
        referenceId={organizationId}
        canCheckout={canCheckout}
        isFoundingOpen={isFoundingOfferOpen()}
        offer={offer}
        currentPlanId={
          pickerState.kind === "upgrade" ? pickerState.currentPlanId : undefined
        }
      />
    ) : null;
  const invoicesList = invoices ? (
    <InvoicesList invoices={invoices} organizationSlug={organizationSlug} />
  ) : null;

  if (
    summary.every(
      (customer) => !customer.subscriptions.length && !customer.orders.length,
    )
  ) {
    return (
      <>
        <BillingEmpty
          workspace={entitlements}
          note={canManage ? undefined : t("settings.access.choose")}
        />
        {usageMeters}
        {planPicker}
        {topUpPacks}
        {invoicesList}
      </>
    );
  }

  return (
    <>
      {renewalNotice}
      <SubscriptionsList
        referenceId={organizationId}
        referenceType={BillingReference.ORGANIZATION}
        canManage={canChange}
      />
      {usageMeters ?? <UsageUnavailable />}
      {invoicesList}
      {planPicker}
      {topUpPacks}
      <OrdersList
        referenceId={organizationId}
        referenceType={BillingReference.ORGANIZATION}
        canManage={canChange}
      />
      {canChange ? (
        <BillingInfo
          referenceId={organizationId}
          referenceType={BillingReference.ORGANIZATION}
        />
      ) : null}
    </>
  );
}
