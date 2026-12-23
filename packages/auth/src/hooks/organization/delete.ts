import { APIError } from "better-auth/api";

import { canSubscriptionStillBill } from "@workspace/billing";
import { getCustomersWithPurchasesByReferenceId } from "@workspace/billing/server";
import { logger } from "@workspace/shared/logger";

import { getWorkspaceEraser } from "./erase";
import { assertTwoFactorPolicy } from "./two-factor";
import { OrganizationHooks } from "./types";

export const { beforeDeleteOrganization } = {
  beforeDeleteOrganization: async ({ organization, user }, ctx) => {
    await assertTwoFactorPolicy({
      organizationId: organization.id,
      userId: user.id,
    });

    const customers = await getCustomersWithPurchasesByReferenceId(
      organization.id,
    );
    const activeSubscriptions = customers.flatMap((customer) =>
      customer.subscriptions.filter(canSubscriptionStillBill),
    );

    if (activeSubscriptions.length > 0) {
      throw new Error(
        "You cannot delete this organization because it has active subscriptions.",
      );
    }

    // Issue #76: the eraser deletes the stored objects, then the workspace
    // rows and its audit event in one transaction. Better Auth's own delete
    // that follows finds nothing left. Without an eraser, refuse.
    const eraseWorkspace = getWorkspaceEraser();
    if (!eraseWorkspace) {
      throw new APIError("INTERNAL_SERVER_ERROR", {
        code: "WORKSPACE_ERASE_UNAVAILABLE",
        message: "Workspace deletion is not available right now.",
      });
    }

    try {
      await eraseWorkspace({
        workspaceId: organization.id,
        actorUserId: user.id,
        headers: ctx?.headers ?? ctx?.request?.headers,
      });
    } catch (error) {
      if (error instanceof APIError) throw error;
      logger.error(
        {
          workspaceId: organization.id,
          error: error instanceof Error ? error.message : String(error),
        },
        "Workspace erase failed; the workspace rows were kept",
      );
      throw new APIError("INTERNAL_SERVER_ERROR", {
        code: "WORKSPACE_ERASE_FAILED",
        message: "The workspace could not be deleted. Try again.",
      });
    }
  },
} satisfies OrganizationHooks;
