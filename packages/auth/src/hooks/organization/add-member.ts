import { APIError } from "better-auth/api";

import { sendNewInvitationEmail } from "../../lib/invitation-email";
import {
  cancelInvitationOverLimit,
  undoMemberOverLimit,
} from "../../lib/invitation-limits";
import { syncSubscriptionSeats } from "../../lib/server";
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
  /** Keeps the member limit, and only then sends the email. */
  afterCreateInvitation: async ({ invitation, inviter, organization }) => {
    if (await cancelInvitationOverLimit(invitation)) {
      throw new APIError("FORBIDDEN", {
        code: "INVITATION_LIMIT_REACHED",
        message: "Invitation limit reached",
      });
    }
    await sendNewInvitationEmail(invitation, {
      inviter: inviter.name,
      workspace: organization.name,
    });
  },
  /** Keeps the member limit when invitations are accepted together. */
  afterAcceptInvitation: async ({ invitation, member, organization }) => {
    if (await undoMemberOverLimit({ invitationId: invitation.id, member })) {
      throw new APIError("FORBIDDEN", {
        code: "ORGANIZATION_MEMBERSHIP_LIMIT_REACHED",
        message: "Organization membership limit reached",
      });
    }
    await syncSubscriptionSeats(organization.id);
  },
} satisfies OrganizationHooks;
