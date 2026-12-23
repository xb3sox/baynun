import { APIError } from "better-auth/api";
import { describe, expect, it, vi } from "vitest";

import { beforeDeleteOrganization } from "../delete";
import { registerWorkspaceEraser, type WorkspaceEraser } from "../erase";

vi.mock("../two-factor", () => ({ assertTwoFactorPolicy: async () => {} }));
const purchases = vi.hoisted(() => ({
  subscriptions: [] as { status: string; store: string }[],
}));
vi.mock("@workspace/billing/server", () => ({
  getCustomersWithPurchasesByReferenceId: async () => [purchases],
}));

const organization = {
  id: "org-76",
  name: "Workspace",
  slug: "workspace-76",
  createdAt: new Date(),
};
const user = {
  id: "user-76",
  name: "Owner",
  email: "owner-76@example.com",
  emailVerified: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const codeOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(APIError);
  return error instanceof APIError ? error.body?.code : undefined;
};

// One module, one registry: the order of these tests matters.
describe("beforeDeleteOrganization erases the workspace (issue #76)", () => {
  it("refuses the delete while no eraser is registered", async () => {
    expect(
      await codeOf(beforeDeleteOrganization({ organization, user }, undefined)),
    ).toBe("WORKSPACE_ERASE_UNAVAILABLE");
  });

  it("hands the workspace and the deleting owner to the eraser", async () => {
    const eraser = vi.fn<WorkspaceEraser>(async () => {});
    registerWorkspaceEraser(eraser);

    await beforeDeleteOrganization({ organization, user }, undefined);

    expect(eraser).toHaveBeenCalledWith({
      workspaceId: organization.id,
      actorUserId: user.id,
      headers: undefined,
    });
  });

  it("keeps a workspace whose refunded subscription still renews (#980)", async () => {
    const eraser = vi.fn<WorkspaceEraser>(async () => {});
    registerWorkspaceEraser(eraser);
    purchases.subscriptions = [{ status: "unpaid", store: "stripe" }];
    await expect(
      beforeDeleteOrganization({ organization, user }, undefined),
    ).rejects.toThrow("active subscriptions");
    expect(eraser).not.toHaveBeenCalled();

    purchases.subscriptions = [{ status: "canceled", store: "stripe" }];
    await beforeDeleteOrganization({ organization, user }, undefined);
    expect(eraser).toHaveBeenCalledOnce();
  });

  it("refuses the delete when the erase fails", async () => {
    registerWorkspaceEraser(async () => {
      throw new Error("storage unavailable");
    });

    expect(
      await codeOf(beforeDeleteOrganization({ organization, user }, undefined)),
    ).toBe("WORKSPACE_ERASE_FAILED");
  });
});
