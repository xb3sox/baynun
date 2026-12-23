import { describe, expect, it, vi } from "vitest";

import { deleteUser } from "../delete";

const purchases = vi.hoisted(() => ({
  subscriptions: [] as { status: string; store: string }[],
}));
const erase = vi.hoisted(() => vi.fn<() => Promise<void>>(async () => {}));

vi.mock("@workspace/billing/server", () => ({
  getCustomersWithPurchasesByReferenceId: async () => [purchases],
}));
vi.mock("@workspace/db/server", () => ({
  db: { select: () => ({ from: () => ({ where: async () => [] }) }) },
}));
vi.mock("../../../lib/server", () => ({
  getOrganizationsBlockingAccountDeletion: async () => [],
  syncSubscriptionSeats: async () => {},
}));
vi.mock("../../../lib/signup-attribution", () => ({
  eraseUserSignupAttribution: erase,
  eraseUserWaitlistEntry: async () => {},
}));

const user = {
  id: "user-980",
  name: "Owner",
  email: "owner-980@example.com",
  emailVerified: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("deleteUser.before", () => {
  it("keeps an account whose refunded subscription still renews (#980)", async () => {
    purchases.subscriptions = [{ status: "unpaid", store: "stripe" }];
    await expect(deleteUser.before(user)).rejects.toThrow(
      "active subscriptions",
    );
    expect(erase).not.toHaveBeenCalled();

    purchases.subscriptions = [{ status: "canceled", store: "stripe" }];
    await deleteUser.before(user);
    expect(erase).toHaveBeenCalledOnce();
  });
});
