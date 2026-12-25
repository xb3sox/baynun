import { APIError } from "better-auth/api";

import { eq } from "@workspace/db";
import { organization as organizationTable } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { seedDefaultCannedResponses } from "../../lib/canned-defaults";
import { isOverWorkspaceLimit } from "../../lib/invitation-limits";
import { startWorkspaceTrial } from "../../lib/server";
import { linkSignupAttribution } from "../../lib/signup-attribution";
import { OrganizationHooks } from "./types";

export const { afterCreateOrganization } = {
  /**
   * Issue #64: every new workspace starts with the Arabic saved replies.
   * Best effort: the workspace is already created and usable without them,
   * and the seed is idempotent, so a failure is logged instead of failing
   * the create request.
   */
  afterCreateOrganization: async ({ organization, user }) => {
    // Keeps the workspace limit (#1030): undoes one that went over it.
    if (await isOverWorkspaceLimit(user.id)) {
      await db
        .delete(organizationTable)
        .where(eq(organizationTable.id, organization.id));
      throw new APIError("FORBIDDEN", {
        code: "YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS",
        message: "You have reached the maximum number of organizations",
      });
    }

    try {
      await seedDefaultCannedResponses(organization.id);
    } catch (error) {
      logger.error(
        `Failed to seed default canned responses for workspace ${organization.id}`,
        error,
      );
    }

    // Issue #564: the creator's signup source goes to their first workspace.
    try {
      await linkSignupAttribution({
        userId: user.id,
        organizationId: organization.id,
      });
    } catch (error) {
      logger.error(
        `Failed to link the signup source to workspace ${organization.id}`,
        error,
      );
    }

    // Issue #71: every new workspace starts its free trial (one per owner).
    // Kept in this one hook: a second `afterCreateOrganization` spread into
    // the hooks object would silently replace this one.
    await startWorkspaceTrial(
      organization.id,
      new Date(organization.createdAt),
      user.id,
    );
  },
} satisfies OrganizationHooks;
