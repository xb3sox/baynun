/**
 * Stripe is the selected billing provider (#839), but the Moyasar code stays
 * so it can be re-selected after the Saudi CR. Suites that cover Moyasar pin
 * it with these mock factories (the mocks themselves must be in the test
 * file, as `vi.mock` is hoisted per file):
 *
 *   vi.mock("@workspace/billing-web/server", () =>
 *     import("./pin-moyasar").then((m) => m.moyasarServer()));
 *   vi.mock("@workspace/billing-web/provider", () =>
 *     import("./pin-moyasar").then((m) => m.moyasarProvider()));
 */
import { vi } from "vitest";

import type * as Provider from "@workspace/billing-web/provider";
import type * as Server from "@workspace/billing-web/server";

/** `@workspace/billing-web/server` as it is with Moyasar selected. */
export const moyasarServer = async (): Promise<
  Record<keyof typeof Server, unknown>
> => {
  const { strategy } = await import("@workspace/billing-web/moyasar");
  const { fillSeatIdentity, foundingSeatStatus, grantSeat, withdrawSeat } =
    await vi.importActual<typeof Server>("@workspace/billing-web/server");
  return {
    fillSeatIdentity,
    foundingSeatStatus,
    grantSeat,
    withdrawSeat,
    webhookHandler: strategy.webhookHandler,
    checkout: strategy.checkout,
    quotePlans: strategy.quotePlans,
    closeFoundingCheckouts: strategy.closeFoundingCheckouts,
    getBillingPortal: strategy.getBillingPortal,
    provider: strategy.provider,
    updateSubscription: strategy.updateSubscription,
    recordUsage: strategy.recordUsage,
    getUsage: strategy.getUsage,
    retention: strategy.retention,
    cancelSubscription: strategy.cancelSubscription,
    canChangeRenewal: strategy.canChangeRenewal,
    checkCancelable: strategy.checkCancelable,
  };
};

/** `@workspace/billing-web/provider` with Moyasar selected. */
export const moyasarProvider = async () => {
  const actual = await vi.importActual<typeof Provider>(
    "@workspace/billing-web/provider",
  );
  return {
    ...actual,
    SELECTED_BILLING_PROVIDER: "moyasar",
    SELECTED_BILLING_CAPABILITIES: actual.BILLING_CAPABILITIES.moyasar,
  };
};
