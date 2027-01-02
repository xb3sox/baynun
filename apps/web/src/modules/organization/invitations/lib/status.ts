import { handle } from "@workspace/api/utils";
import { logger } from "@workspace/shared/logger";

import { api } from "~/lib/api/server";

interface InvitationLink {
  readonly email?: string;
  readonly inviteToken?: string;
  readonly invitationId?: string;
}

/**
 * Where an invitation stands. Only a link signed for its email gets an answer
 * (`getInvitationStatus` in the API); any other is "unknown", as is a check
 * that failed: the page then says nothing about the invitation.
 */
export const getInvitationStatus = async ({
  email,
  inviteToken,
  invitationId,
}: InvitationLink) => {
  if (typeof email !== "string" || typeof inviteToken !== "string") {
    return "unknown";
  }
  try {
    const { status } = await handle(api.auth["invitation-status"].$post)({
      json: { email, inviteToken, invitationId },
    });
    return status;
  } catch (error) {
    logger.error(error, "Invitation status check failed");
    return "unknown";
  }
};

export type InvitationStatus = Awaited<ReturnType<typeof getInvitationStatus>>;

/** Nothing left to accept: say why in place of the form. */
export const hasEnded = (status: InvitationStatus) =>
  status === "expired" ||
  status === "canceled" ||
  status === "used" ||
  status === "closed";
