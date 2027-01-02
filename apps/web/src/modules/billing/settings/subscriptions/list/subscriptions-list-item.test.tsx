// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BillingReference, SubscriptionStatus } from "@workspace/billing";

import { SubscriptionsListItem } from "./subscriptions-list-item";

vi.mock("~/modules/billing/lib/api", () => ({ billing: {} }));
vi.mock("~/modules/billing/features-list", () => ({
  FeaturesList: () => null,
}));
vi.mock("~/modules/billing/subscriptions/billing-period-progress", () => ({
  BillingPeriodProgress: () => null,
}));
vi.mock(
  "~/modules/billing/settings/subscriptions/cancel/cancel-subscription",
  () => ({ CancelSubscription: () => <i data-part="survey" /> }),
);
vi.mock("~/modules/billing/settings/portal/portal-link", () => ({
  PortalLink: ({ cancelSubscriptionId }: { cancelSubscriptionId?: string }) => (
    <i>{cancelSubscriptionId ? `cancel:${cancelSubscriptionId}` : "manage"}</i>
  ),
}));
vi.mock("@workspace/i18n", () => ({
  isKey: () => false,
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));

const render = (
  status: SubscriptionStatus,
  store = "stripe",
  canManage?: boolean,
) =>
  renderToStaticMarkup(
    <SubscriptionsListItem
      referenceId="org-1"
      referenceType={BillingReference.ORGANIZATION}
      canManage={canManage}
      subscription={{
        id: "sub-1",
        customerId: "customer-1",
        externalId: "sub_1",
        variantId: "starter-month-usd",
        status,
        store,
        periodStartsAt: new Date(),
        periodEndsAt: new Date(Date.now() + 1000),
        trialStartsAt: null,
        trialEndsAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }}
    />,
  );

describe("SubscriptionsListItem", () => {
  it("links past due and unpaid Stripe subscriptions to the cancel page (#980)", () => {
    for (const status of [
      SubscriptionStatus.PAST_DUE,
      SubscriptionStatus.UNPAID,
    ]) {
      const html = render(status);
      expect(html).toContain("manage");
      expect(html).toContain("cancel:sub-1");
      expect(html).not.toContain("survey");
    }
    expect(render(SubscriptionStatus.ACTIVE)).not.toContain("cancel:");
    expect(render(SubscriptionStatus.CANCELED)).not.toContain("cancel:");
    expect(render(SubscriptionStatus.PAST_DUE, "moyasar")).not.toContain(
      "cancel:",
    );
  });

  it("shows the plan and its state, but no way to change it, to who cannot", () => {
    for (const status of [
      SubscriptionStatus.ACTIVE,
      SubscriptionStatus.PAST_DUE,
    ]) {
      const html = render(status, "stripe", false);
      expect(html).toContain("subscription.status.");
      expect(html).not.toContain("manage");
      expect(html).not.toContain("cancel:");
      expect(html).not.toContain("survey");
    }
    expect(render(SubscriptionStatus.ACTIVE)).toContain("survey");
  });
});
