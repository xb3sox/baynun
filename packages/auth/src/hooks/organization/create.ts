import { logger } from "@workspace/shared/logger";

import { seedDefaultCannedResponses } from "../../lib/canned-defaults";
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
