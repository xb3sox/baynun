import { APIError } from "better-auth/api";

import { eq } from "@workspace/db";
import { invitation as invitationTable } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { isOverInvitationLimit } from "../../lib/invitation-limits";
import { syncSubscriptionSeats } from "../../lib/server";
import { InvitationStatus } from "../../types";
import { OrganizationHooks } from "./types";

export const {
  beforeAddMember,
  afterAddMember,
  afterAcceptInvitation,
  afterCreateInvitation,
} = {
  beforeAddMember: async () => {
    /**
     * Here you can enforce any business logic before adding a member to the organization.
     * For example, for one-time per-seat purchase you can check if the organization has any
     * seats left and if not force the owner/admin to purchase more seats.
     */
  },
  afterAddMember: async ({ organization }) => {
    await syncSubscriptionSeats(organization.id);
  },
  /** Keeps the member limit: cancels an invitation that went over it. */
  afterCreateInvitation: async ({ invitation, organization }) => {
    if (!(await isOverInvitationLimit(organization.id))) return;
    await db
      .update(invitationTable)
      .set({ status: InvitationStatus.CANCELED })
      .where(eq(invitationTable.id, invitation.id));
    throw new APIError("FORBIDDEN", {
      code: "INVITATION_LIMIT_REACHED",
      message: "Invitation limit reached",
    });
  },
  afterAcceptInvitation: async ({ organization }) => {
    await syncSubscriptionSeats(organization.id);
  },
} satisfies OrganizationHooks;
