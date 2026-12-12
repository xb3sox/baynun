import { beforeEach, describe, expect, it, vi } from "vitest";

import { BillingPlan } from "@workspace/billing";

import { assertWorkspaceCanScheduleResync } from "../modules/billing/entitlements";
import { isWorkspaceAllowedToResync } from "../modules/knowledge/schedule";

const plans = new Map<string, BillingPlan>();

vi.mock("@workspace/billing/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/billing/server")>();
  return {
    ...actual,
    getCustomersWithPurchasesByReferenceId: async (workspaceId: string) => {
      const plan = plans.get(workspaceId);
      return plan ? [{ entitlements: [{ id: plan, active: true }] }] : [];
    },
  };
});

describe("scheduled re-sync is premium or higher", () => {
  beforeEach(() => {
    plans.clear();
  });

  it("refuses a schedule on the free plan with 403", async () => {
    const error = await assertWorkspaceCanScheduleResync("ws_free").catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      status: 403,
      code: "billing.scheduled_resync_required",
    });
  });

  it("allows a schedule on premium and enterprise", async () => {
    plans.set("ws_premium", BillingPlan.STARTER);
    plans.set("ws_enterprise", BillingPlan.GROWTH);
    await expect(
      assertWorkspaceCanScheduleResync("ws_premium"),
    ).resolves.toBeUndefined();
    await expect(
      assertWorkspaceCanScheduleResync("ws_enterprise"),
    ).resolves.toBeUndefined();
  });

  it("leaves a free workspace out of the worker tick", async () => {
    await expect(isWorkspaceAllowedToResync("ws_free")).resolves.toBe(false);
  });
});
